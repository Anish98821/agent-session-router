import type { SessionRecord, SessionStatus } from '@/api';
import { basename, relativeFrom } from '@/lib/paths';

export interface ProjectGroup {
  /** Absolute path of the project root — the group's stable identity. */
  root: string;
  /** What a human recognises it by. */
  name: string;
  sessions: SessionRecord[];
  /** Sessions currently running, for the at-a-glance count on the header. */
  runningCount: number;
  /** Running *or* starting. What the dashboard and the switcher count, because
   * "is anything alive in here" is the question they answer, and a session
   * mid-spawn is alive — it is holding the workDir and a channel port. */
  activeCount: number;
  /** Errored sessions, surfaced separately: a project with a failure in it is
   * the one you want to open, and folding that into a total hides it. */
  errorCount: number;
}

/** Alive right now, in the sense the dashboard means it.
 *
 * `starting` counts. A session that is mid-spawn holds its workDir and its
 * channel port, and the single most-documented failure mode in this codebase is
 * one that never finishes starting — so a view of "what is running" that
 * silently omits them hides exactly the sessions worth looking at. */
export function isActive(session: SessionRecord): boolean {
  return session.status === 'running' || session.status === 'starting';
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
      group = {
        root,
        name: basename(root),
        sessions: [],
        runningCount: 0,
        activeCount: 0,
        errorCount: 0,
      };
      groups.set(root, group);
    }
    group.sessions.push(session);
    if (session.status === 'running') group.runningCount += 1;
    if (isActive(session)) group.activeCount += 1;
    if (session.status === 'error') group.errorCount += 1;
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

/** How many of the most recent finished sessions the rail keeps inline before
 * the rest go to the archive. Three is enough to answer "what did I just stop?"
 * without the finished work outgrowing the running work — which is the whole
 * complaint this exists to fix. */
export const RECENT_INACTIVE_LIMIT = 3;

/**
 * Splits sessions into the ones doing something and the ones that are finished.
 *
 * The rail shows `active` inline and only the newest few of `inactive`, because
 * stopped and errored sessions accumulate forever while running ones do not —
 * left inline they eventually bury the sessions you actually came to look at.
 * Both halves keep the incoming order, which is `createdAt` descending, so
 * nothing reshuffles under the cursor on a poll tick.
 */
export function partitionByActivity(sessions: SessionRecord[]): {
  active: SessionRecord[];
  inactive: SessionRecord[];
} {
  const active: SessionRecord[] = [];
  const inactive: SessionRecord[] = [];
  for (const session of sessions) (isActive(session) ? active : inactive).push(session);
  return { active, inactive };
}

/** How many sessions sit in each status, for the dashboard's tiles.
 *
 * Every status is present with an explicit zero rather than only the ones that
 * occur. A tile that vanishes when its count reaches zero makes the row reflow
 * on a poll tick and, worse, makes "no errors" indistinguishable from "the
 * error tile isn't a thing this dashboard shows". */
export function statusTotals(sessions: SessionRecord[]): Record<SessionStatus, number> {
  const totals: Record<SessionStatus, number> = { running: 0, starting: 0, stopped: 0, error: 0 };
  for (const session of sessions) totals[session.status] += 1;
  return totals;
}

/** The group a session belongs to, or undefined if it isn't in the list. */
export function projectRootOf(sessions: SessionRecord[], sessionId: string): string | undefined {
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) return undefined;
  return session.projectRoot || session.workDir;
}
