import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { newReplyId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import type { AdapterEvent, ClaudeAdapterInfo, CreateSessionInput, ReplyEvent } from '../../types.js';
import type { AdapterHandle, SessionAdapter } from '../SessionAdapter.js';
import { allocatePort } from './portAllocator.js';
import { writeMcpConfig } from './mcpConfig.js';
import { spawnClaudeSession } from './processManager.js';

interface ClaudeHandleState {
  sessionId: string;
  port: number;
  process: ChildProcess;
  mcpConfigPath: string;
  replyCallback?: (reply: ReplyEvent) => void;
}

const HEALTH_POLL_TIMEOUT_MS = 10_000;
const HEALTH_POLL_INTERVAL_MS = 250;

async function waitForHealth(port: number): Promise<void> {
  const deadline = Date.now() + HEALTH_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch {
      // not up yet, keep polling
    }
    await new Promise((r) => setTimeout(r, HEALTH_POLL_INTERVAL_MS));
  }
  throw new Error(`Channel subprocess on port ${port} did not become healthy within ${HEALTH_POLL_TIMEOUT_MS}ms`);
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
  ) {}

  async create(input: CreateSessionInput, sessionId: string): Promise<AdapterHandle> {
    const port = await allocatePort();
    const sessionDir = path.join(this.dataDir, 'sessions', sessionId);
    const { path: mcpConfigPath } = writeMcpConfig(sessionDir, {
      sessionId,
      channelPort: port,
      callbackBaseUrl: this.callbackBaseUrl,
    });

    const child = spawnClaudeSession({
      workDir: input.workDir,
      mcpConfigPath,
      onStdout: (chunk) => logger.info('claude stdout', { sessionId, chunk }),
      onStderr: (chunk) => logger.warn('claude stderr', { sessionId, chunk }),
      onExit: (code) => {
        logger.info('claude process exited', { sessionId, code });
        this.states.delete(sessionId);
      },
    });

    await waitForHealth(port);

    const state: ClaudeHandleState = { sessionId, port, process: child, mcpConfigPath };
    this.states.set(sessionId, state);

    const info: ClaudeAdapterInfo = { channelPort: port, pid: child.pid, mcpConfigPath };
    return { sessionId, info };
  }

  async deliver(handle: AdapterHandle, event: AdapterEvent): Promise<void> {
    const state = this.states.get(handle.sessionId);
    if (!state) throw new Error(`No live Claude channel for session ${handle.sessionId}`);

    const res = await fetch(`http://127.0.0.1:${state.port}/inject`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: event.content, meta: event.meta }),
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
