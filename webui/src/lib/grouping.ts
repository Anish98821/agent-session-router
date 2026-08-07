import type { SessionRecord } from '@/api';
import { basename, relativeFrom } from '@/lib/paths';

export interface ProjectGroup {
  /** Absolute path of the project root — the group's stable identity. */
  root: string;
  /** What a human recognises it by. */
  name: string;
  sessions: SessionRecord[];
  /** Sessions currently running, for the at-a-glance count on the header. */
  runningCount: number;
}

/**
 * Groups sessions by their project.
 *
 * Ordering is by `createdAt`, never `updatedAt`, in **both** dimensions. That
 * is a deliberate interaction decision, not an arbitrary one: `updatedAt` moves
 * on every status change and every event, so ordering by it would reshuffle
 * rows underneath a user mid-click on a 3s poll tick. `createdAt` is immutable,
 * so a row stays where it is for as long as it exists.
 *
 * `projectRoot` is optional on the wire (records written before grouping
 * existed lack it), so fall back to `workDir` — which is what the server would
 * have derived for a session outside any repository anyway.
 */
export function groupByProject(sessions: SessionRecord[]): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();

  for (const session of sessions) {
    const root = session.projectRoot || session.workDir;
    let group = groups.get(root);
    if (!group) {
      group = { root, name: basename(root), sessions: [], runningCount: 0 };
      groups.set(root, group);
    }
    group.sessions.push(session);
    if (session.status === 'running') group.runningCount += 1;
  }

  for (const group of groups.values()) {
    group.sessions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // Newest project first, by its newest session. Also stable, for the reason
  // above: it is derived only from createdAt.
  return [...groups.values()].sort((a, b) =>
    b.sessions[0].createdAt.localeCompare(a.sessions[0].createdAt),
  );
}

/**
 * What to call a session *inside* its project group.
 *
 * Not the folder name: within a group that is the project's own name, so every
 * row would read identically and the list would carry no information — which
 * is exactly what grouping was supposed to fix. In order of usefulness:
 *
 * 1. the operator's own name for it, if they set one;
 * 2. the path relative to the project root, for a session in a subdirectory;
 * 3. the short session id, which is always unique.
 *
 * Only `name` is consulted for (1). The server promotes a legacy
 * `metadata.name` onto the field when it restores a record and strips the alias
 * on any rename, so reading the metadata bag here too would just be a second
 * way to disagree with the server about what a session is called.
 */
export function sessionLabel(session: SessionRecord): string {
  const named = session.name?.trim();
  if (named) return named;

  const relative = relativeFrom(session.projectRoot || session.workDir, session.workDir);
  if (relative) return relative;

  return session.id.replace(/^sess_/, '').slice(0, 8);
}

/** The group a session belongs to, or undefined if it isn't in the list. */
export function projectRootOf(sessions: SessionRecord[], sessionId: string): string | undefined {
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) return undefined;
  return session.projectRoot || session.workDir;
}
