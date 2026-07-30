import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionRegistry } from '../../src/registry/SessionRegistry.js';
import type { SessionAdapter } from '../../src/adapters/SessionAdapter.js';
import { EventStore } from '../../src/delivery/eventStore.js';
import { MockAdapter } from './mockAdapter.js';

describe('SessionRegistry', () => {
  let dataDir: string;
  let adapter: MockAdapter;
  let registry: SessionRegistry;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-registry-'));
    adapter = new MockAdapter();
    registry = new SessionRegistry({ claude: adapter, codex: adapter }, dataDir, new EventStore(), [dataDir]);
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('returns a starting record immediately, then flips it to running', async () => {
    const record = registry.create({ agentType: 'claude', workDir: dataDir });
    // Synchronous: the caller is not blocked on the agent spawning.
    expect(record.status).toBe('starting');
    expect(record.agentType).toBe('claude');

    await registry.whenSettled(record.id);
    expect(registry.get(record.id).status).toBe('running');
  });

  it('records a failed start on the session instead of rejecting', async () => {
    adapter.createError = new Error('channel never came up');
    const record = registry.create({ agentType: 'claude', workDir: dataDir });
    expect(record.status).toBe('starting');

    await registry.whenSettled(record.id);
    const settled = registry.get(record.id);
    expect(settled.status).toBe('error');
    expect(settled.lastError).toBe('channel never came up');
  });

  it('destroys a handle that finishes starting after the session was removed', async () => {
    adapter.createDelayMs = 30;
    const record = registry.create({ agentType: 'claude', workDir: dataDir });
    // Delete while still `starting` — the handle does not exist yet, so
    // remove() cannot tear it down and the background start must do it.
    await registry.remove(record.id);
    await registry.whenSettled(record.id);

    expect(() => registry.get(record.id)).toThrow();
    expect(adapter.destroyed).toContain(record.id);
  });

  it('lists sessions with agentType/status filters', async () => {
    const a = registry.create({ agentType: 'claude', workDir: dataDir });
    await registry.whenSettled(a.id);
    expect(registry.list({ agentType: 'claude' })).toHaveLength(1);
    expect(registry.list({ agentType: 'codex' })).toHaveLength(0);
    expect(registry.list({ status: 'running' }).map((r) => r.id)).toEqual([a.id]);
  });

  it('removes a session and calls adapter.destroy', async () => {
    const record = registry.create({ agentType: 'claude', workDir: dataDir });
    await registry.whenSettled(record.id);
    await registry.remove(record.id);
    expect(() => registry.get(record.id)).toThrow();
    expect(adapter.destroyed).toContain(record.id);
  });

  it('persists sessions to a JSON snapshot and restores them, marking running sessions stopped', async () => {
    const record = registry.create({ agentType: 'claude', workDir: dataDir });
    await registry.whenSettled(record.id);
    registry.flush(); // avoid depending on the 500ms save debounce in tests

    const snapshotPath = path.join(dataDir, 'sessions.json');
    expect(fs.existsSync(snapshotPath)).toBe(true);

    const restoredRegistry = new SessionRegistry({ claude: adapter, codex: adapter }, dataDir, new EventStore(), [dataDir]);
    const restored = restoredRegistry.get(record.id);
    expect(restored.status).toBe('stopped');
    expect(restored.lastError).toMatch(/restarted/i);
  });

  describe('resume', () => {
    /** Creates a session, snapshots it, and returns a registry restored from
     * that snapshot — i.e. the state after a router restart. */
    async function afterRestart(): Promise<{ id: string; restored: SessionRegistry }> {
      const record = registry.create({ agentType: 'claude', workDir: dataDir });
      await registry.whenSettled(record.id);
      registry.flush();
      adapter.resumableSessions.add(record.id);
      const restored = new SessionRegistry({ claude: adapter, codex: adapter }, dataDir, new EventStore(), [dataDir]);
      return { id: record.id, restored };
    }

    it('marks a restored session resumable when the adapter says so', async () => {
      const { id, restored } = await afterRestart();
      const record = restored.get(id);
      expect(record.status).toBe('stopped');
      expect(record.resumable).toBe(true);
    });

    it('does not offer resume when the adapter cannot find the conversation', async () => {
      // The transcript can be deleted between runs. `resumable` is recomputed
      // at restore for exactly this reason — a Resume button that always 409s
      // is worse than no button.
      const record = registry.create({ agentType: 'claude', workDir: dataDir });
      await registry.whenSettled(record.id);
      registry.flush();
      // adapter.resumableSessions deliberately left empty.
      const restored = new SessionRegistry({ claude: adapter, codex: adapter }, dataDir, new EventStore(), [dataDir]);
      expect(restored.get(record.id).resumable).toBe(false);
    });

    it('relaunches through the adapter and returns to running', async () => {
      const { id, restored } = await afterRestart();
      const record = restored.resume(id);
      expect(record.status).toBe('starting');

      await restored.whenSettled(id);
      expect(restored.get(id).status).toBe('running');
      expect(adapter.resumed).toContain(id);
    });

    it('keeps the session id and workDir, so webhook senders keep working', async () => {
      const { id, restored } = await afterRestart();
      const before = restored.get(id);
      restored.resume(id);
      await restored.whenSettled(id);

      const after = restored.get(id);
      expect(after.id).toBe(before.id);
      expect(after.workDir).toBe(before.workDir);
      expect(after.createdAt).toBe(before.createdAt);
    });

    it('clears the previous restart error rather than leaving it stale', async () => {
      const { id, restored } = await afterRestart();
      expect(restored.get(id).lastError).toMatch(/restarted/i);
      restored.resume(id);
      await restored.whenSettled(id);
      expect(restored.get(id).lastError).toBeUndefined();
    });

    it('refuses to resume a session that is already running', async () => {
      const record = registry.create({ agentType: 'claude', workDir: dataDir });
      await registry.whenSettled(record.id);
      expect(() => registry.resume(record.id)).toThrow(/already running/i);
      expect(adapter.resumed).not.toContain(record.id);
    });

    it('throws for an unknown session', () => {
      expect(() => registry.resume('sess_nope')).toThrow(/not found/i);
    });

    it('refuses up front when the adapter has no conversation to resume', async () => {
      // Found by running the real server: without a synchronous gate this
      // answered 202 for a session recorded before --session-id existed, and
      // the real reason only appeared on the record seconds later as an error.
      const record = registry.create({ agentType: 'claude', workDir: dataDir });
      await registry.whenSettled(record.id);
      registry.flush();
      // resumableSessions deliberately empty -> canResume() is false.
      const restored = new SessionRegistry({ claude: adapter, codex: adapter }, dataDir, new EventStore(), [dataDir]);

      expect(() => restored.resume(record.id)).toThrow(/no conversation to resume/i);
      expect(adapter.resumed).not.toContain(record.id);
    });

    it('lets an adapter that cannot self-assess still attempt a resume', async () => {
      // Offering needs positive knowledge; refusing does too. An adapter with
      // no canResume() should not be blocked, only left unadvertised.
      const { id } = await afterRestart();
      const base = new MockAdapter();
      const noSelfAssess: SessionAdapter = {
        agentType: 'claude',
        create: (input, sessionId) => base.create(input, sessionId),
        deliver: (handle, event) => base.deliver(handle, event),
        onReply: (handle, cb) => base.onReply(handle, cb),
        destroy: (handle) => base.destroy(handle),
        resume: (record) => base.resume(record),
      };

      const reg = new SessionRegistry({ claude: noSelfAssess, codex: noSelfAssess }, dataDir, new EventStore(), [dataDir]);
      expect(reg.get(id).resumable).toBe(false); // not advertised
      expect(() => reg.resume(id)).not.toThrow(); // but not blocked
      await reg.whenSettled(id);
      expect(base.resumed).toContain(id);
    });

    it('records a failed relaunch on the session instead of rejecting', async () => {
      const { id, restored } = await afterRestart();
      adapter.resumeError = new Error('channel never came up');
      restored.resume(id);
      await restored.whenSettled(id);

      const settled = restored.get(id);
      expect(settled.status).toBe('error');
      expect(settled.lastError).toBe('channel never came up');
    });

    it('re-checks the workDir allowlist, which may have narrowed since creation', async () => {
      const { id } = await afterRestart();
      // Restart with a policy that no longer covers this session's workDir.
      const otherRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-root-'));
      try {
        const narrowed = new SessionRegistry({ claude: adapter, codex: adapter }, dataDir, new EventStore(), [otherRoot]);
        expect(() => narrowed.resume(id)).toThrow();
        expect(adapter.resumed).not.toContain(id);
      } finally {
        fs.rmSync(otherRoot, { recursive: true, force: true });
      }
    });

    it('reports 501-shaped failure for an adapter with no resume support', async () => {
      const { id } = await afterRestart();
      // The core must never assume an agent can resume — same rule as
      // attachTerminal. This is an adapter that simply doesn't declare the
      // optional member, which is how the Codex stub (or any API-driven
      // adapter) would look.
      const base = new MockAdapter();
      const noResume: SessionAdapter = {
        agentType: 'claude',
        create: (input, sessionId) => base.create(input, sessionId),
        deliver: (handle, event) => base.deliver(handle, event),
        onReply: (handle, cb) => base.onReply(handle, cb),
        destroy: (handle) => base.destroy(handle),
      };

      const registryNoResume = new SessionRegistry(
        { claude: noResume, codex: noResume },
        dataDir,
        new EventStore(),
        [dataDir],
      );
      expect(() => registryNoResume.resume(id)).toThrow(/does not support resuming/i);
    });
  });
});
