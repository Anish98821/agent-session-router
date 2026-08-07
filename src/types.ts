export type AgentType = 'claude' | 'codex';

export type SessionStatus = 'starting' | 'running' | 'stopped' | 'error';

export interface ClaudeAdapterInfo {
  channelPort: number;
  pid?: number;
  mcpConfigPath: string;
  /** Claude Code's OWN conversation id, which we choose up front and pass as
   * `--session-id`, rather than the router's session id. It is what makes
   * `--resume` possible after a router restart, so it must survive into the
   * snapshot — unlike `channelToken`, which is a secret and stays in adapter
   * state. Not a credential: it only names a transcript on this machine. */
  claudeSessionId?: string;
}

export type AdapterInfo = ClaudeAdapterInfo | Record<string, never>;

export interface SessionRecord {
  id: string;
  agentType: AgentType;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  workDir: string;
  /** What the operator calls this session, if they named it. The one field the
   * UI reads for a label — a `name` key in `metadata` is honoured as an input
   * alias when the session is created and promoted to here on restore, so
   * there is never a second place to look. Absent means unnamed, which is the
   * normal case: the UI falls back to the path and then the id. */
  name?: string;
  /** Enclosing project (git repo root, else the workDir itself), used to group
   * sessions in the UI. Derived from `workDir` and recomputed on every boot —
   * never edited, so it cannot drift from the folders that exist. Optional
   * only for records written before grouping existed. */
  projectRoot?: string;
  metadata: Record<string, string>;
  adapterInfo: AdapterInfo;
  lastError?: string;
  /** Set on a `stopped` record when the agent can be relaunched with its
   * conversation intact (see SessionRegistry.resume). Derived at restore time
   * from the adapter, never persisted as truth — a transcript can be deleted
   * between runs, and offering a Resume button that 409s is worse than not
   * offering one. */
  resumable?: boolean;
}

export interface CreateSessionInput {
  agentType: AgentType;
  workDir: string;
  /** Optional label. Falls back to `metadata.name` for callers written before
   * this was first-class (see lib/sessionName.ts). */
  name?: string;
  metadata?: Record<string, string>;
}

export interface AdapterEvent {
  id: string;
  sessionId: string;
  content: string;
  meta?: Record<string, string>;
  receivedAt: string;
}

export interface ReplyEvent {
  id: string;
  sessionId: string;
  eventId?: string;
  text: string;
  receivedAt: string;
}

export interface WebhookEnvelope {
  content: string;
  callback_url?: string;
  meta?: Record<string, string>;
}
