import type {
  AdapterEvent,
  AdapterInfo,
  AgentType,
  CreateSessionInput,
  ReplyEvent,
  SessionRecord,
} from '../types.js';

/**
 * A handle an adapter uses internally to track a live session (process refs,
 * ports, etc). `info` is the subset that gets persisted onto the SessionRecord.
 */
export interface AdapterHandle {
  sessionId: string;
  info: AdapterInfo;
}

/**
 * Agent-agnostic contract. The registry/routes layer only ever talks to this
 * interface, keyed by agentType via AdapterRegistry — it never imports a
 * concrete adapter directly.
 */
export interface SessionAdapter {
  readonly agentType: AgentType;

  /**
   * Optional synchronous gate, checked before a session record is created.
   * Session creation is otherwise asynchronous — the record is returned in
   * `starting` and failures land on it as `status: 'error'`. Conditions known
   * up front (an unimplemented adapter, an invalid workDir) should throw here
   * instead, so the API can reject them with a real status code rather than
   * accepting a session that is guaranteed to fail.
   */
  preflight?(input: CreateSessionInput): void;

  /** Provision whatever's needed (spawn process, allocate port, write config) and return a handle. */
  create(input: CreateSessionInput, sessionId: string): Promise<AdapterHandle>;

  /** Push an inbound event into the running session. Resolves on send, not on the agent processing it. */
  deliver(handle: AdapterHandle, event: AdapterEvent): Promise<void>;

  /** Register a callback invoked whenever the session produces a reply. */
  onReply(handle: AdapterHandle, callback: (reply: ReplyEvent) => void): void;

  /** Tear down the handle's resources (kill process, close listener, free port). */
  destroy(handle: AdapterHandle): Promise<void>;

  /**
   * Optional: attach a live terminal to the session's underlying pty.
   *
   * Deliberately optional so the core stays agent-agnostic. Not every agent is
   * pty-backed — the Codex adapter isn't implemented at all, and a future
   * adapter might drive an API rather than a terminal. Callers must treat its
   * absence as "this agent has no terminal" (the route answers 501) rather
   * than assuming every session has one.
   */
  attachTerminal?(handle: AdapterHandle, listener: TerminalListener): TerminalAttachment;

  /**
   * Optional: relaunch a session that a previous router process had running,
   * with its conversation intact.
   *
   * Optional for the same reason as `attachTerminal` — the core must not
   * assume every agent can do this. An agent with no notion of a persisted
   * conversation simply doesn't implement it and the route answers 501.
   *
   * This is a *resume*, not a reattach: the original OS process is gone (the
   * router owns the pty master, so the child dies with the router). The new
   * process gets a new pid, a new channel port and a new channel token, and
   * an empty terminal scrollback. What survives is the agent's conversation.
   */
  resume?(record: SessionRecord): Promise<AdapterHandle>;

  /**
   * Optional: whether `resume` is likely to succeed for this record — used to
   * decide whether to *offer* the action. Best-effort by nature (it inspects
   * state the agent owns), so `resume` must still fail cleanly on its own.
   */
  canResume?(record: SessionRecord): boolean;
}

export interface TerminalListener {
  /** Raw pty output, including ANSI. Not normalised — the client is a real
   * terminal emulator and needs the escape sequences intact. */
  onData(chunk: string): void;
  onExit?(code: number): void;
}

export interface TerminalAttachment {
  /** Output produced before this client attached, so a terminal opened
   * mid-session shows history instead of a blank screen. */
  scrollback: string;
  cols: number;
  rows: number;
  /** Keystrokes from the client into the pty. */
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /** Stop receiving output. Must NEVER kill the pty — closing a browser tab
   * has to leave the agent running. */
  detach(): void;
}
