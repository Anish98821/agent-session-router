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

/** One piece of an event's payload.
 *
 * The shape is MCP's, not the Anthropic API's — `{type:'image', data, mimeType}`
 * rather than `{type:'image', source:{type:'base64', media_type, data}}` —
 * because the transport that carries these into a session is an MCP
 * notification from `channelServer.ts`. Matching the wire format we actually
 * speak means blocks pass through untranslated; matching the API's would mean
 * converting at the one hop that matters and getting to choose twice.
 *
 * Kept as a discriminated union on `type` so an unknown block from a future
 * sender is a parse error at the edge rather than something that reaches the
 * agent half-understood. */
export interface TextContentBlock {
  type: 'text';
  text: string;
}

export interface ImageContentBlock {
  type: 'image';
  /** Base64, WITHOUT a `data:` prefix — the prefix is a browser URL syntax, not
   * part of the encoding, and accepting both spellings means every consumer has
   * to strip it. `lib/content.ts` rejects it with a message saying so. */
  data: string;
  /** e.g. `image/png`. Restricted to the formats a browser renders inline; see
   * ALLOWED_IMAGE_MIME_TYPES. */
  mimeType: string;
}

export type ContentBlock = TextContentBlock | ImageContentBlock;

/** What a sender may put in `content`.
 *
 * A BARE STRING STAYS LEGAL, and that is the point of the union rather than a
 * migration to blocks. Every sender written before this posts a string, the
 * lenient raw-body path in routes/webhooks.ts produces one, and `curl -d 'text'`
 * is the interface the landing page leads with. Consumers should not branch on
 * it themselves — `toContentBlocks()` in lib/content.ts collapses both spellings
 * to one array, in one place. */
export type EventContent = string | ContentBlock[];

export interface AdapterEvent {
  id: string;
  sessionId: string;
  content: EventContent;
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
  content: EventContent;
  callback_url?: string;
  meta?: Record<string, string>;
}
