import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { AccessDeniedError, ValidationError } from '../lib/errors.js';
import { assertAllowedDirectory, isInside } from '../lib/workspaceRoots.js';
import { config } from '../config.js';

export interface BrowseEntry {
  name: string;
  path: string;
  hidden: boolean;
}

export interface BrowseResult {
  path: string;
  parent: string | null;
  /** Filesystem roots the picker can jump to: drive letters on Windows, `/`
   * elsewhere. Lets the UI escape a root, where `parent` is necessarily null. */
  roots: string[];
  /** Platform path separator, so the UI can split a path into breadcrumbs
   * without having to guess from the string. */
  separator: string;
  home: string;
  entries: BrowseEntry[];
}

/** Errno codes meaning "the directory is there, you just can't look inside".
 * Windows reports EPERM for the reparse-point junctions scattered through
 * AppData; POSIX uses EACCES. Either way it's the caller's problem, not a
 * server fault, so these become a 403 rather than an unhandled 500. */
const DENIED_CODES = new Set(['EPERM', 'EACCES']);

function errnoOf(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null ? (err as NodeJS.ErrnoException).code : undefined;
}

function isHidden(name: string): boolean {
  return name.startsWith('.');
}

/** Windows has no drive-enumeration API in Node, so probe A:–Z: directly.
 * Non-existent letters reject fast, and this only runs once per browse call. */
async function listRoots(): Promise<string[]> {
  if (process.platform !== 'win32') return ['/'];
  const letters = Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:${path.sep}`);
  const checked = await Promise.all(
    letters.map(async (root) => ((await fs.access(root).then(() => true, () => false)) ? root : null)),
  );
  return checked.filter((root): root is string => root !== null);
}

async function browse(targetPath: string, showHidden: boolean, allowedRoots: string[]): Promise<BrowseResult> {
  // Refuse before touching the filesystem, so the picker cannot be used to
  // probe for the existence of paths outside the allowlist.
  const resolved = assertAllowedDirectory(targetPath, allowedRoots);

  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch (err) {
    if (DENIED_CODES.has(errnoOf(err) ?? '')) {
      throw new AccessDeniedError(`Permission denied: ${resolved}`);
    }
    throw new ValidationError(`Path does not exist: ${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new ValidationError(`Not a directory: ${resolved}`);
  }

  let dirents;
  try {
    dirents = await fs.readdir(resolved, { withFileTypes: true });
  } catch (err) {
    if (DENIED_CODES.has(errnoOf(err) ?? '')) {
      throw new AccessDeniedError(`Permission denied: ${resolved}`);
    }
    throw err;
  }

  const candidates = await Promise.all(
    dirents.map(async (d) => {
      const full = path.join(resolved, d.name);
      // Junctions and symlinks report as links, not directories, so resolve
      // them before deciding — otherwise real directories (e.g. a symlinked
      // project folder) silently vanish from the listing.
      let isDir = d.isDirectory();
      if (!isDir && d.isSymbolicLink()) {
        isDir = await fs.stat(full).then((s) => s.isDirectory(), () => false);
      }
      if (!isDir) return null;
      return { name: d.name, path: full, hidden: isHidden(d.name) };
    }),
  );

  const entries = candidates
    .filter((e): e is BrowseEntry => e !== null && (showHidden || !e.hidden))
    .sort((a, b) => a.name.localeCompare(b.name));

  // `parent` is null at the top of the *allowlist*, not just at a filesystem
  // root — otherwise the UI would offer an "up" step that always 403s.
  const parentPath = path.dirname(resolved);
  const parent =
    parentPath === resolved || !allowedRoots.some((root) => isInside(root, parentPath)) ? null : parentPath;

  return {
    path: resolved,
    parent,
    // The configured roots, not every drive letter: these are the places the
    // picker may actually go, and probing A:-Z: leaked what is mounted.
    roots: allowedRoots,
    separator: path.sep,
    // Empty when home is not inside the allowlist, so the UI can hide its
    // "Home" shortcut instead of offering a button that always 403s. The
    // server decides, because the server owns the policy — a client-side
    // prefix test would reintroduce the /home/anish-evil bug.
    home: allowedRoots.some((root) => isInside(root, os.homedir())) ? os.homedir() : '',
    entries,
  };
}

export function filesystemRouter(allowedRoots: string[] = config.allowedRoots): Router {
  const router = Router();

  router.get('/fs/browse', async (req, res, next) => {
    try {
      // Default to the first permitted root rather than home: with a custom
      // allowlist, home may not be listable at all.
      const fallback = allowedRoots[0] ?? os.homedir();
      const requested = typeof req.query.path === 'string' && req.query.path.length ? req.query.path : fallback;
      const showHidden = req.query.showHidden === '1' || req.query.showHidden === 'true';
      res.json(await browse(requested, showHidden, allowedRoots));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
