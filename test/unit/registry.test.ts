import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionRegistry } from '../../src/registry/SessionRegistry.js';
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
});
