import crypto from 'node:crypto';
import path from 'node:path';
import type { IPty } from 'node-pty';
import { secretsMatch } from '../../lib/auth.js';
import { config } from '../../config.js';
import { SessionNotResumableError } from '../../lib/errors.js';
import { newReplyId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import type {
  AdapterEvent,
  ClaudeAdapterInfo,
  CreateSessionInput,
  ReplyEvent,
  SessionRecord,
} from '../../types.js';
import type {
  AdapterHandle,
  SessionAdapter,
  TerminalAttachment,
  TerminalListener,
} from '../SessionAdapter.js';
import { allocatePort } from './portAllocator.js';
import { writeMcpConfig } from './mcpConfig.js';
import { PTY_COLS, PTY_ROWS, spawnClaudeSession } from './processManager.js';
import { TerminalSession } from './terminalSession.js';
import { hasTranscript } from './transcripts.js';

interface LaunchOptions {
  sessionId: string;
  workDir: string;
  claudeSessionId: string;
  resume?: boolean;
}

interface ClaudeHandleState {
  sessionId: string;
  port: number;
  process: IPty;
  mcpConfigPath: string;
  replyCallback?: (reply: ReplyEvent) => void;
  terminal: TerminalSession;
  /** Secret this session's channel subprocess presents on /internal replies. */
  channelToken: string;
  /** Secret the router presents to the channel subprocess on /inject. */
  injectToken: string;
}

const HEALTH_POLL_INTERVAL_MS = 250;

export interface WaitForHealthOptions {
  timeoutMs: number;
  /** Lets the poll abort the moment the pty dies instead of burning the full
   * timeout on a process that is never coming back. */
  hasExited: () => boolean;
  /** Tail of the pty's output, surfaced in the failure message — without it
   * the timeout says nothing about *why* Claude never got to the MCP server. */
  recentOutput: () => string;
}

async function waitForHealth(port: number, options: WaitForHealthOptions): Promise<void> {
  const deadline = Date.now() + options.timeoutMs;
  while (Date.now() < deadline) {
    if (options.hasExited()) {
      throw new Error(
        `Claude process exited before the channel subprocess on port ${port} came up.` +
          formatDiagnostics(options.recentOutput()),
      );
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch {
      // not up yet, keep polling
    }
    await new Promise((r) => setTimeout(r, HEALTH_POLL_INTERVAL_MS));
  }
  throw new Error(
    `Channel subprocess on port ${port} did not become healthy within ${options.timeoutMs}ms.` +
      formatDiagnostics(options.recentOutput()),
  );
}

function formatDiagnostics(output: string): string {
  const trimmed = output.trim();
  if (!trimmed) {
    return ' The Claude CLI produced no output at all — check that `claude` is on PATH and can start in this workDir.';
  }
  return ` Last output from the Claude CLI:\n${trimmed.slice(-1200)}`;
}

/**
 * Router talks to the Claude adapter via HTTP against a per-session channel
 * subprocess (see channelServer.ts) that Claude Code itself spawns per its
 * generated .mcp.json. This class owns: allocating that subprocess's port,
 * spawning the `claude` CLI pointed at the generated config, waiting for the
 * channel to come up, and proxying deliver()/reply plumbing over HTTP.
 */
export class ClaudeAdapter implements SessionAdapter {
  readonly agentType = 'claude' as const;
  private readonly states = new Map<string, ClaudeHandleState>();

  constructor(
    private readonly dataDir: string,
    private readonly callbackBaseUrl: string,
    private readonly healthTimeoutMs: number = config.channelHealthTimeoutMs,
  ) {}

  async create(input: CreateSessionInput, sessionId: string): Promise<AdapterHandle> {
    // Claude Code will happily pick its own conversation id, but then the only
    // way to learn it is to scrape the TUI. Choosing it here is what lets a
    // later `--resume` name this exact conversation.
    return this.launch({ sessionId, workDir: input.workDir, claudeSessionId: crypto.randomUUID() });
  }

  /** Relaunch a session from a previous router process with its conversation
   * intact. The pty, port and channel token are all new — only the agent's
   * conversation carries over. */
  async resume(record: SessionRecord): Promise<AdapterHandle> {
    const claudeSessionId = (record.adapterInfo as ClaudeAdapterInfo).claudeSessionId;
    if (!claudeSessionId) {
      throw new SessionNotResumableError(
        record.id,
        'no Claude conversation id was recorded (the session predates resume support)',
      );
    }
    if (!hasTranscript(record.workDir, claudeSessionId)) {
      throw new SessionNotResumableError(
        record.id,
        `no Claude transcript found for conversation ${claudeSessionId} — it may have been deleted`,
      );
    }
    return this.launch({ sessionId: record.id, workDir: record.workDir, claudeSessionId, resume: true });
  }

  canResume(record: SessionRecord): boolean {
    const claudeSessionId = (record.adapterInfo as ClaudeAdapterInfo).claudeSessionId;
    return Boolean(claudeSessionId) && hasTranscript(record.workDir, claudeSessionId!);
  }

  /** Shared spawn path for create and resume. Kept as one function so the two
   * cannot drift: a resumed session must get the same channel wiring, health
   * gate and orphan-kill behaviour as a fresh one. */
  private async launch(options: LaunchOptions): Promise<AdapterHandle> {
    const { sessionId, workDir, claudeSessionId } = options;
    const port = await allocatePort();
    const sessionDir = path.join(this.dataDir, 'sessions', sessionId);
    // Session-scoped, so one session's channel cannot post replies as another,
    // and so the /internal route stays closed even when callbackBaseUrl is a
    // public URL (which --host / --callback-base-url both make possible).
    //
    // Re-minted on every launch rather than reused across a resume: the old
    // token was handed to a process that is gone, and a resumed session should
    // not inherit a credential whose exposure history we can't reason about.
    const channelToken = crypto.randomBytes(32).toString('hex');
    const injectToken = crypto.randomBytes(32).toString('hex');
    // Rewritten every launch too — the port is freshly allocated, so the
    // config from the previous run points the channel at the wrong place.
    const { path: mcpConfigPath } = writeMcpConfig(sessionDir, {
      sessionId,
      channelPort: port,
      callbackBaseUrl: this.callbackBaseUrl,
      channelToken,
      injectToken,
    });

    let exited = false;
    let outputTail = '';

    // Created before the spawn so no output is missed between the pty
    // starting and the terminal buffer existing — the trust prompt and any
    // early failure both land in the first few hundred milliseconds.
    let terminal: TerminalSession | undefined;

    const child = spawnClaudeSession({
      workDir,
      mcpConfigPath,
      claudeSessionId,
      resume: options.resume,
      onData: (chunk) => {
        outputTail = (outputTail + chunk).slice(-4000);
        terminal?.push(chunk);
        logger.info('claude output', { sessionId, chunk });
      },
      onExit: (code) => {
        exited = true;
        logger.info('claude process exited', { sessionId, code });
        terminal?.markExited(code);
        this.states.delete(sessionId);
      },
    });

    terminal = new TerminalSession(child, PTY_COLS, PTY_ROWS);

    try {
      await waitForHealth(port, {
        timeoutMs: this.healthTimeoutMs,
        hasExited: () => exited,
        recentOutput: () => outputTail,
      });
    } catch (err) {
      // The pty was never recorded in `states` (that happens below, only on
      // success), so destroy() cannot reach it — without this kill every
      // failed spawn orphans a live `claude` process holding the workDir and
      // its port, and the orphans slow down every subsequent attempt.
      if (exited) {
        logger.warn('Channel never came up; Claude process had already exited', { sessionId, port, pid: child.pid });
      } else {
        logger.warn('Channel never came up; killing orphaned Claude process', { sessionId, port, pid: child.pid });
        try {
          child.kill();
        } catch (killErr) {
          logger.error('Failed to kill orphaned Claude process', { sessionId, pid: child.pid, error: String(killErr) });
        }
      }
      throw err;
    }

    // Note the token is kept here and deliberately NOT put on ClaudeAdapterInfo,
    // which is serialised into the session record and returned by GET /sessions.
    const state: ClaudeHandleState = { sessionId, port, process: child, mcpConfigPath, terminal, channelToken, injectToken };
    this.states.set(sessionId, state);

    const info: ClaudeAdapterInfo = { channelPort: port, pid: child.pid, mcpConfigPath, claudeSessionId };
    return { sessionId, info };
  }

  async deliver(handle: AdapterHandle, event: AdapterEvent): Promise<void> {
    const state = this.states.get(handle.sessionId);
    if (!state) throw new Error(`No live Claude channel for session ${handle.sessionId}`);

    const res = await fetch(`http://127.0.0.1:${state.port}/inject`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${state.injectToken}` },
      // event_id rides along so the agent can name the event in `reply` — the
      // only way a reply gets correlated with what it answers, which routing a
      // cluster reply back to its sender depends on. Ours wins over a
      // same-named key a webhook sender put in meta.
      body: JSON.stringify({ content: event.content, meta: { ...event.meta, event_id: event.id } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Channel subprocess rejected event: HTTP ${res.status}`);
    }
  }

  onReply(handle: AdapterHandle, callback: (reply: ReplyEvent) => void): void {
    const state = this.states.get(handle.sessionId);
    if (!state) throw new Error(`No live Claude channel for session ${handle.sessionId}`);
    state.replyCallback = callback;
  }

  async destroy(handle: AdapterHandle): Promise<void> {
    const state = this.states.get(handle.sessionId);
    if (!state) return;
    state.process.kill();
    this.states.delete(handle.sessionId);
  }

  /** The pty is real and already running, so a terminal is just another
   * consumer of it. Absent for adapters that aren't pty-backed — the route
   * turns that into a 501. */
  attachTerminal(handle: AdapterHandle, listener: TerminalListener): TerminalAttachment {
    const state = this.states.get(handle.sessionId);
    if (!state) throw new Error(`No live Claude session ${handle.sessionId}`);
    return state.terminal.attach(listener);
  }

  /** Whether a presented credential is this session's channel token.
   *
   * The /internal reply route is not covered by the operator auth token — the
   * channel subprocess is spawned by Claude Code and can only be configured
   * through the env in its .mcp.json — so this is what keeps that route from
   * being an unauthenticated hole once auth is on. */
  verifyChannelToken(sessionId: string, presented: string | undefined): boolean {
    const state = this.states.get(sessionId);
    if (!state || !presented) return false;
    return secretsMatch(presented, state.channelToken);
  }

  /** Invoked by the router's internal HTTP route when a channel subprocess's
   * `reply` tool POSTs a reply back (see channelServer.ts / server.ts). */
  handleReplyFromChannel(sessionId: string, text: string, eventId?: string): boolean {
    const state = this.states.get(sessionId);
    if (!state?.replyCallback) return false;
    const reply: ReplyEvent = {
      id: newReplyId(),
      sessionId,
      eventId,
      text,
      receivedAt: new Date().toISOString(),
    };
    state.replyCallback(reply);
    return true;
  }
}
