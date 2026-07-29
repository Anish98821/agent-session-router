import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PersistenceStore } from '../../src/registry/persistence.js';
import { DataDirLockedError } from '../../src/lib/errors.js';
import type { SessionRecord } from '../../src/types.js';

/**
 * Two routers sharing a dataDir silently destroy each other's sessions:
 * `save()` rewrites the whole file from a private in-memory list, so whichever
 * writes last wins and the loser's sessions vanish with no error and no
 * symptom until a restart reloads. These tests pin the guard against that.
 */
describe('PersistenceStore dataDir lock', () => {
  let dataDir: string;
  const stores: PersistenceStore[] = [];

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-persist-'));
  });

  afterEach(() => {
    while (stores.length) stores.pop()!.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function open(dir: string): PersistenceStore {
    const store = new PersistenceStore(dir);
    stores.push(store);
    return store;
  }

  const lockPath = () => path.join(dataDir, 'router.lock');

  it('writes a lock file naming the owning pid', () => {
    open(dataDir);
    expect(JSON.parse(fs.readFileSync(lockPath(), 'utf-8')).pid).toBe(process.pid);
  });

  it('refuses a dataDir held by another live process, naming that pid', () => {
    // A pid that exists but is not us: the parent process. Falls back to pid 1,
    // which is alive on every platform this runs on.
    const otherPid = process.ppid && process.ppid !== process.pid ? process.ppid : 1;
    fs.writeFileSync(lockPath(), JSON.stringify({ pid: otherPid, startedAt: new Date().toISOString() }));

    expect(() => open(dataDir)).toThrow(DataDirLockedError);
    expect(() => new PersistenceStore(dataDir)).toThrow(new RegExp(String(otherPid)));
    // And it must point at the fix rather than just complaining.
    expect(() => new PersistenceStore(dataDir)).toThrow(/--data-dir/);
  });

  it('reclaims a lock whose pid is no longer alive', () => {
    // Very high pid that is not in use; if it somehow is, the test would fail
    // loudly rather than silently pass.
    const deadPid = 0x7ffffffe;
    fs.writeFileSync(lockPath(), JSON.stringify({ pid: deadPid, startedAt: new Date().toISOString() }));

    // A crashed router must not require deleting a file by hand.
    expect(() => open(dataDir)).not.toThrow();
    expect(JSON.parse(fs.readFileSync(lockPath(), 'utf-8')).pid).toBe(process.pid);
  });

  it('reclaims a corrupt lock rather than wedging forever', () => {
    // A crash mid-write leaves a truncated file; refusing to start on one
    // would be unrecoverable without manual intervention.
    fs.writeFileSync(lockPath(), '{"pid":');
    expect(() => open(dataDir)).not.toThrow();
  });

  it('allows a second store in the same process', () => {
    // Re-entry is not the footgun being guarded — reloading a snapshot within
    // one process is legitimate, and the pid check must not treat us as a rival.
    open(dataDir);
    expect(() => open(dataDir)).not.toThrow();
  });

  it('keeps two different dataDirs independent', () => {
    const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-persist-b-'));
    try {
      const a = open(dataDir);
      const b = open(otherDir);

      const record = (id: string): SessionRecord => ({
        id,
        agentType: 'claude',
        status: 'running',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        workDir: dataDir,
        metadata: {},
        adapterInfo: {},
      });

      a.save([record('sess_a')]);
      b.save([record('sess_b')]);

      expect(a.load().map((r) => r.id)).toEqual(['sess_a']);
      expect(b.load().map((r) => r.id)).toEqual(['sess_b']);
    } finally {
      fs.rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('releases the lock on close, so a fresh store can take it', () => {
    const store = new PersistenceStore(dataDir);
    store.close();
    expect(fs.existsSync(lockPath())).toBe(false);
  });
});

describe('PersistenceStore.save', () => {
  let dataDir: string;
  let store: PersistenceStore;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-persist-save-'));
    store = new PersistenceStore(dataDir);
  });

  afterEach(() => {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('writes through a per-pid temp file, not a shared one', () => {
    // With a fixed `sessions.json.tmp`, two concurrent saves write the same
    // path and one renameSync can move a half-written file into place.
    const seen: string[] = [];
    const realRename = fs.renameSync;
    const spy = (from: fs.PathLike, to: fs.PathLike) => {
      seen.push(String(from));
      return realRename(from, to);
    };
    (fs as { renameSync: typeof fs.renameSync }).renameSync = spy as typeof fs.renameSync;
    try {
      store.save([]);
    } finally {
      (fs as { renameSync: typeof fs.renameSync }).renameSync = realRename;
    }

    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(`.${process.pid}.tmp`);
  });

  it('round-trips records and leaves no temp file behind', () => {
    store.save([]);
    expect(store.load()).toEqual([]);
    expect(fs.readdirSync(dataDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});
