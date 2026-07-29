import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AccessDeniedError, ValidationError } from './errors.js';

/**
 * Which directories a session may be rooted at, and which the picker may list.
 *
 * `POST /sessions` spawns an agent with Bash and Edit at the caller's chosen
 * `workDir`, so this is the difference between "start a session in my projects"
 * and "run code anywhere on this machine". `GET /fs/browse` shares the same
 * policy deliberately — a picker that shows folders the API then refuses is
 * incoherent, and the enumeration is itself an information leak.
 *
 * This lives in the **core**, not in an adapter's `preflight` hook. `preflight`
 * is adapter-owned, so a policy there would have to be reimplemented by every
 * future adapter, and a new adapter would be insecure by omission — a silent
 * failure mode. Enforcement happens in SessionRegistry.create, just before
 * `adapter.preflight`, keeping the synchronous-rejection behaviour that hook
 * was built for.
 */

/** win32 uses ';' because ':' appears in every drive-letter path. */
export const ROOTS_DELIMITER = process.platform === 'win32' ? ';' : ':';

export function parseAllowedRoots(raw: string | undefined): string[] {
  if (!raw?.trim()) {
    // Default is the user's home, not "anywhere": an unset-means-unrestricted
    // default would reproduce exactly the hole this exists to close. Not
    // "nothing" either, which would make a fresh install look broken.
    return [os.homedir()];
  }
  return raw
    .split(ROOTS_DELIMITER)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => path.resolve(entry));
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** True if `target` is `root` or lives underneath it.
 *
 * Compares path *segments* via path.relative rather than string prefixes:
 * `/home/anish-evil` must not pass a `/home/anish` root, which a
 * `startsWith` check would happily allow. */
export function isInside(root: string, target: string): boolean {
  if (samePath(root, target)) return true;
  const rel = path.relative(root, target);
  if (!rel) return true;
  return !path.isAbsolute(rel) && !rel.split(path.sep).includes('..');
}

/**
 * Resolves `input` and asserts it is an existing directory inside the
 * allowlist. Returns the real (symlink-resolved) path.
 *
 * Resolution uses **fs.realpathSync, not path.resolve**: a symlink inside an
 * allowed root pointing at `/` would otherwise walk straight out of the
 * allowlist while looking compliant. That is the single easiest way to get
 * this check wrong.
 */
export function assertAllowedDirectory(input: string, roots: string[]): string {
  if (!input?.trim()) throw new ValidationError('workDir must not be empty');

  let real: string;
  try {
    real = fs.realpathSync(path.resolve(input));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      // Distinct from "outside the allowlist" on purpose — the operator needs
      // to tell a typo from a policy refusal.
      throw new ValidationError(`No such directory: ${input}`);
    }
    if (code === 'EPERM' || code === 'EACCES') {
      throw new AccessDeniedError(`Permission denied: ${input}`);
    }
    throw err;
  }

  if (!fs.statSync(real).isDirectory()) {
    throw new ValidationError(`Not a directory: ${input}`);
  }

  // Roots are realpath'd too, so a symlinked root (/tmp -> /private/tmp on
  // macOS is the common one) still matches a realpath'd target.
  const realRoots = roots.map((root) => {
    try {
      return fs.realpathSync(root);
    } catch {
      return path.resolve(root);
    }
  });

  if (!realRoots.some((root) => isInside(root, real))) {
    throw new AccessDeniedError(
      `Directory is outside the permitted roots: ${input}. ` +
        `Permitted: ${realRoots.join(ROOTS_DELIMITER)} (set ROUTER_ALLOWED_ROOTS to change this).`,
    );
  }

  return real;
}
