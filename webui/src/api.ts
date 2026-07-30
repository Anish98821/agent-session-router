/** Type-only re-export of the server's own contract, so the client cannot
 * drift from the API it consumes. These imports are erased at build time —
 * Vite never resolves into src/, and no server code ends up in the bundle. */
export type {
  AdapterEvent,
  AgentType,
  ReplyEvent,
  SessionRecord,
  SessionStatus,
} from '../../src/types.js';

import type { AgentType, SessionRecord, SessionStatus } from '../../src/types.js';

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
  const res = await fetch(path, options);
  if (res.status === 401) {
    // The session cookie expired or was cleared. The login form is served by
    // the server itself, so a navigation is the whole recovery — showing an
    // "Authentication required" toast on a 3s poll loop would just stack
    // toasts forever while the user could do nothing about it.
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

/** Whether the router is running with a token configured. Public, so it works
 * before the app has any credential. */
export function authStatus(): Promise<{ required: boolean }> {
  return api<{ required: boolean }>('/auth/status');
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
  metadata: Record<string, string>;
}): Promise<SessionRecord> {
  return api<SessionRecord>('/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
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
