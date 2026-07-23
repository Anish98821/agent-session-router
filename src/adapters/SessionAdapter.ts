import type { AdapterEvent, AdapterInfo, AgentType, CreateSessionInput, ReplyEvent } from '../types.js';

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

  /** Provision whatever's needed (spawn process, allocate port, write config) and return a handle. */
  create(input: CreateSessionInput, sessionId: string): Promise<AdapterHandle>;

  /** Push an inbound event into the running session. Resolves on send, not on the agent processing it. */
  deliver(handle: AdapterHandle, event: AdapterEvent): Promise<void>;

  /** Register a callback invoked whenever the session produces a reply. */
  onReply(handle: AdapterHandle, callback: (reply: ReplyEvent) => void): void;

  /** Tear down the handle's resources (kill process, close listener, free port). */
  destroy(handle: AdapterHandle): Promise<void>;
}
