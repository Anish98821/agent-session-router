import fs from 'node:fs';
import path from 'node:path';
import type { SessionRecord } from '../types.js';
import { DataDirLockedError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

interface LockContents {
  pid: number;
  startedAt: string;
}

/** Every held lock's release function. Process-level handlers are installed
 * once for the whole set rather than per store — a process can construct many
 * stores, and three listeners each would trip Node's max-listeners warning. */
const activeReleases = new Set<() => void>();
let processHandlersInstalled = false;

function installProcessHandlers(): void {
  if (processHandlersInstalled) return;
  processHandlersInstalled = true;

  const releaseAll = () => {
    for (const release of activeReleases) release();
  };

  process.once('exit', releaseAll);
  // 'exit' does not fire for signals, and a lock left behind by Ctrl-C would
  // be reclaimed on the next run, but only after a confusing warning.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      releaseAll();
      process.exit(0);
    });
  }
}

/** True if a process with this pid exists. Signal 0 performs the
 * permission/existence check without delivering anything. EPERM means it
 * exists but belongs to another user — still alive, so still a conflict. */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class PersistenceStore {
  private readonly filePath: string;
  private readonly lockPath: string;
  private releaseLock: (() => void) | undefined;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'sessions.json');
    this.lockPath = path.join(dataDir, 'router.lock');
    this.acquireLock();
  }

  /**
   * Fails loudly when a *different* live router process already owns this
   * dataDir.
   *
   * Without this, two routers sharing a dataDir silently destroy each other:
   * each holds a private in-memory list and `save()` rewrites the whole file
   * with only its own sessions, so whichever writes last wins and the other's
   * sessions vanish — with no error, and no symptom until a restart reloads.
   */
  private acquireLock(): void {
    const contents: LockContents = { pid: process.pid, startedAt: new Date().toISOString() };
    const write = (flag: 'wx' | 'w') =>
      fs.writeFileSync(this.lockPath, JSON.stringify(contents, null, 2), { encoding: 'utf-8', flag });

    try {
      // 'wx' is the atomic create-if-absent primitive — no check-then-write race.
      write('wx');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;

      const holder = this.readLock();

      // Same process: not a conflict, and no release handlers to add. A second
      // store can legitimately be constructed in one process (reloading a
      // snapshot), and the footgun this guards is two OS processes writing the
      // same file, not re-entry.
      if (holder && holder.pid === process.pid) return;

      if (holder && isProcessAlive(holder.pid)) {
        throw new DataDirLockedError(
          `Data directory is already in use by router process ${holder.pid} (started ${holder.startedAt}). ` +
            `Give the second instance its own --data-dir (and --port). Lock file: ${this.lockPath}`,
        );
      }

      // Stale lock from a crashed or hard-killed run. Reclaiming it is what
      // keeps this guard from becoming an annoyance that needs a file deleted
      // by hand after every crash.
      logger.warn('Reclaiming stale router lock', {
        lockPath: this.lockPath,
        stalePid: holder?.pid ?? null,
      });
      write('w');
    }

    this.installReleaseHandlers();
  }

  private readLock(): LockContents | undefined {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.lockPath, 'utf-8')) as LockContents;
      return typeof parsed?.pid === 'number' ? parsed : undefined;
    } catch {
      // Missing, unreadable or truncated (a crash mid-write) — treat as stale
      // rather than wedging the router on a lock it can never satisfy.
      return undefined;
    }
  }

  private installReleaseHandlers(): void {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeReleases.delete(release);
      try {
        // Only remove a lock we still own, so an instance whose lock was
        // reclaimed by a newer one can't delete that newer lock on its way out.
        if (this.readLock()?.pid === process.pid) fs.unlinkSync(this.lockPath);
      } catch {
        // Best effort — a leftover lock is reclaimable via the liveness check.
      }
    };
    this.releaseLock = release;

    activeReleases.add(release);
    installProcessHandlers();
  }

  /** Releases the dataDir lock. For tests, and anything that tears a store
   * down without ending the process. */
  close(): void {
    this.releaseLock?.();
  }

  load(): SessionRecord[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as SessionRecord[];
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      logger.warn('Failed to load session snapshot, starting empty', { error: String(err) });
      return [];
    }
  }

  save(records: SessionRecord[]): void {
    // Per-pid temp name: with a fixed `${filePath}.tmp`, two concurrent saves
    // write the same path and one renameSync can move a half-written or
    // foreign-content file into place.
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(records, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }
}
