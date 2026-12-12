/** Type-only re-export of the server's own contract, so the client cannot
 * drift from the API it consumes. These imports are erased at build time —
 * Vite never resolves into src/, and no server code ends up in the bundle. */
export type {
  AdapterEvent,
  AgentType,
  Cluster,
  ClusterMessage,
  ClusterSummary,
  ContentBlock,
  EventContent,
  ImageContentBlock,
  ReplyEvent,
  SessionRecord,
  SessionStatus,
  TextContentBlock,
} from '../../src/types.js';

import type {
  AgentType,
  ClusterMessage,
  ClusterSummary,
  SessionRecord,
  SessionStatus,
} from '../../src/types.js';

/** Shape returned by GET /sessions/:id/events (src/routes/status.ts). */
export interface SessionEventsResponse {
  events: import('../../src/types.js').AdapterEvent[];
  replies: import('../../src/types.js').ReplyEvent[];
}

/** Shape returned by GET /fs/browse (src/routes/filesystem.ts). */
export interface BrowseEntry {
  name: string;
  path: string;
  hidden: boolean;
}

export interface BrowseResponse {
  path: string;
  parent: string | null;
  roots: string[];
  separator: string;
  home: string;
  entries: BrowseEntry[];
}

/** Mirrors the legacy client's error contract: the server puts a human-readable
 * reason in `error`, and surfacing that beats "HTTP 500" for the whole class of
 * failures this UI hits (bad workDir, EPERM on browse, adapter spawn timeout). */
export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  let res = await fetch(path, options);
  if (res.status === 401) {
    // Retry ONCE before giving up.
    //
    // Rotating the token has an unavoidable window: a request that left before
    // the rotation committed arrives carrying the old credential and comes back
    // 401, even though this browser already holds the new cookie. Redirecting
    // on that first 401 signed the operator out moments after a rotation that
    // was supposed to keep them in — observed live on the 3s poll loop.
    //
    // Retrying is safe for every verb here: a 401 is refused at the gate before
    // any handler runs, so nothing was created, sent or deleted.
    res = await fetch(path, options);
  }
  // 423 Locked: the credential is valid, the UI PIN has timed out. Distinct
  // from 401 on purpose — redirecting to /login here would tell the operator
  // their key is wrong when it is fine. The lock overlay handles it instead.
  if (res.status === 423) {
    for (const listener of lockListeners) listener();
    throw new Error('Locked');
  }
  if (res.status === 401) {
    // Genuinely unauthenticated. The login form is served by the server itself,
    // so a navigation is the whole recovery — an "Authentication required"
    // toast on a 3s poll loop would just stack forever while the user could do
    // nothing about it.
    window.location.assign('/login');
    throw new Error('Authentication required');
  }
  if (res.status === 204) return null as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      (body && typeof body === 'object' && 'error' in body && String(body.error)) ||
      `HTTP ${res.status}`;
    throw new Error(message);
  }
  return body as T;
}

/** Where access control comes from. `env` means ROUTER_AUTH_TOKEN /
 * --auth-token owns it and the UI must not offer to change it. */
export type AuthSource = 'env' | 'stored' | 'none';

/** `admin` is everything; `webhook` can post an event and nothing else — not
 * the session list, and not the terminal. */
export type KeyScope = 'admin' | 'webhook';

export interface ApiKey {
  id: string;
  name: string;
  scope: KeyScope;
  createdAt: string;
  lastUsedAt: string | null;
  /** The main key: rotatable, never revocable. */
  primary?: boolean;
}

export interface AuthStatus {
  required: boolean;
  source: AuthSource;
  canManageKeys: boolean;
  pinRequired: boolean;
  pinUnlocked: boolean;
  pinUpdatedAt: string | null;
}

/** Fired when any call comes back 423 — the key is fine, the browser is locked.
 * A module-level event rather than per-call handling, because the lock can
 * surface on any request including a background poll tick. */
type LockListener = () => void;
const lockListeners = new Set<LockListener>();

export function onLocked(listener: LockListener): () => void {
  lockListeners.add(listener);
  return () => lockListeners.delete(listener);
}

export interface UnlockResult {
  ok: boolean;
  error?: string;
  retryAfterSeconds?: number;
}

/**
 * Deliberately NOT routed through `api()`.
 *
 * A wrong PIN answers 401, and `api()` treats any 401 as "this session's
 * credential is gone" and navigates to /login — which for a mistyped PIN threw
 * the operator out to the sign-in form and told them their key was bad when it
 * was fine. Observed live. This is the one endpoint where a 401 is an expected,
 * meaningful answer, so it reads the response itself.
 */
export async function unlockWithPin(pin: string): Promise<UnlockResult> {
  const res = await fetch('/auth/pin/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  if (res.ok) return { ok: true };
  const body = (await res.json().catch(() => null)) as
    | { error?: string; retryAfterSeconds?: number }
    | null;
  return {
    ok: false,
    error: body?.error ?? `HTTP ${res.status}`,
    retryAfterSeconds: body?.retryAfterSeconds,
  };
}

export function setPin(pin: string): Promise<{ pinRequired: boolean }> {
  return api<{ pinRequired: boolean }>('/auth/pin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
}

export function clearPin(): Promise<null> {
  return api<null>('/auth/pin', { method: 'DELETE' });
}

/** Whether the router is running with access control configured. Public, so it
 * works before the app has any credential. */
export function authStatus(): Promise<AuthStatus> {
  return api<AuthStatus>('/auth/status');
}

/** `currentKeyId` marks the key this browser is authenticated with — revoking
 * that one signs you out, so the table has to be able to say which it is. */
export function listKeys(): Promise<{ keys: ApiKey[]; currentKeyId: string | null }> {
  return api<{ keys: ApiKey[]; currentKeyId: string | null }>('/auth/keys');
}

/** Creates a key. The plaintext comes back exactly once — the server keeps only
 * a hash — so the caller owns showing it before it is gone for good. */
export function createKey(name: string, scope: KeyScope): Promise<{ token: string; key: ApiKey }> {
  return api<{ token: string; key: ApiKey }>('/auth/keys', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, scope }),
  });
}

/** New value for a key; the old one stops working at once. */
export function rotateKey(id: string): Promise<{ token: string; key: ApiKey }> {
  return api(`/auth/keys/${encodeURIComponent(id)}/rotate`, { method: 'POST' });
}

export function revokeKey(id: string): Promise<null> {
  return api<null>(`/auth/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Drops this browser's PIN unlock; the key cookie stays. The caller shows the
 * lock screen itself rather than waiting for the next 423. */
export async function lockUi(): Promise<void> {
  await fetch('/auth/pin/lock', { method: 'POST' });
}

export async function logout(): Promise<void> {
  await fetch('/logout', { method: 'POST' });
  window.location.assign('/login');
}

export function listSessions(filters: {
  agentType?: string;
  status?: string;
}): Promise<SessionRecord[]> {
  const params = new URLSearchParams();
  if (filters.agentType) params.set('agentType', filters.agentType);
  if (filters.status) params.set('status', filters.status);
  const query = params.toString();
  return api<SessionRecord[]>(`/sessions${query ? `?${query}` : ''}`);
}

export function getSession(id: string): Promise<SessionRecord> {
  return api<SessionRecord>(`/sessions/${encodeURIComponent(id)}`);
}

export function getSessionEvents(id: string): Promise<SessionEventsResponse> {
  return api<SessionEventsResponse>(`/sessions/${encodeURIComponent(id)}/events`);
}

export function createSession(input: {
  agentType: AgentType;
  workDir: string;
  name?: string;
  metadata?: Record<string, string>;
}): Promise<SessionRecord> {
  return api<SessionRecord>('/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
}

/** Renames a session, or clears the name when given `null`. Returns the updated
 * record. Touches no process, so it is allowed at any status — labelling a
 * session you are debugging is the case this exists for. */
export function renameSession(id: string, name: string | null): Promise<SessionRecord> {
  return api<SessionRecord>(`/sessions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

/** Relaunches a stopped session with its conversation intact. Returns the
 * record in `starting`; the poll loop picks up the transition to running. */
export function resumeSession(id: string): Promise<SessionRecord> {
  return api<SessionRecord>(`/sessions/${encodeURIComponent(id)}/resume`, { method: 'POST' });
}

export function deleteSession(id: string): Promise<null> {
  return api<null>(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function sendWebhook(id: string, content: string): Promise<unknown> {
  return api<unknown>(`/webhooks/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content }),
  });
}

export function browse(path: string | null, showHidden: boolean): Promise<BrowseResponse> {
  const params = new URLSearchParams();
  if (path) params.set('path', path);
  if (showHidden) params.set('showHidden', '1');
  const query = params.toString();
  return api<BrowseResponse>(`/fs/browse${query ? `?${query}` : ''}`);
}

export type { SessionStatus as Status };

// ── Clusters ────────────────────────────────────────────────────────────
// Only the operator manages clusters; agents see their side through the
// channel's cluster_members / send_to tools, never through these routes.

const JSON_HEADERS = { 'content-type': 'application/json' };

export function listClusters(): Promise<ClusterSummary[]> {
  return api<ClusterSummary[]>('/clusters');
}

export function createCluster(name: string): Promise<ClusterSummary> {
  return api<ClusterSummary>('/clusters', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name }) });
}

export function renameCluster(id: string, name: string): Promise<ClusterSummary> {
  return api<ClusterSummary>(`/clusters/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name }),
  });
}

export function deleteCluster(id: string): Promise<null> {
  return api<null>(`/clusters/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getClusterMessages(id: string): Promise<ClusterMessage[]> {
  return api<ClusterMessage[]>(`/clusters/${encodeURIComponent(id)}/messages`);
}

/** Puts a session in a cluster, or takes it out with `null`. */
export function setSessionCluster(sessionId: string, clusterId: string | null): Promise<SessionRecord> {
  return api<SessionRecord>(`/sessions/${encodeURIComponent(sessionId)}/cluster`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ clusterId }),
  });
}
