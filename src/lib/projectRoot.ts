import fs from 'node:fs';
import path from 'node:path';
import { isInside } from './workspaceRoots.js';

/**
 * The project a session belongs to, for grouping in the UI.
 *
 * Derived from `workDir` rather than stored as its own entity, deliberately: a
 * project the operator has to *create* is a second source of truth that drifts
 * from the folders that actually exist. This is a fact about where a session is
 * rooted, recomputed on every boot, never edited.
 *
 * The key is the enclosing git repository root when there is one, so sessions
 * at `repo/` and `repo/app/` group together instead of reading as unrelated
 * projects. Sessions outside any repo group by their own `workDir`.
 */

/** A git worktree's `.git` is a FILE containing a gitdir pointer, not a
 * directory — checking `isDirectory()` would silently fail to detect worktrees,
 * which is exactly the multi-checkout case grouping is most useful for. */
function hasGitMarker(dir: string): boolean {
  try {
    fs.statSync(path.join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Walks up from `workDir` looking for a repository root.
 *
 * The walk stops at the allowlist boundary as well as at the filesystem root.
 * That is not cosmetic: the resolved project root is offered back to the user
 * as the prefilled `workDir` for "new session in this project", so a root above
 * the permitted directories would prefill a path that `POST /sessions` then
 * refuses with a 403 — the same incoherence `GET /fs/browse` exists to avoid.
 *
 * Returns `workDir` itself when no repository encloses it, so every session
 * always has a project and the UI never needs a null case.
 */
export function resolveProjectRoot(workDir: string, allowedRoots: string[]): string {
  const start = path.resolve(workDir);
  let current = start;

  for (;;) {
    // Never propose a root the caller could not then use.
    const permitted = allowedRoots.some((root) => isInside(path.resolve(root), current));
    if (!permitted) break;

    if (hasGitMarker(current)) return current;

    const parent = path.dirname(current);
    if (parent === current) break; // filesystem root
    current = parent;
  }

  return start;
}
