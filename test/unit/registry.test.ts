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
    registry = new SessionRegistry({ claude: adapter, codex: adapter }, dataDir, new EventStore());
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('creates a session and marks it running', async () => {
    const record = await registry.create({ agentType: 'claude', workDir: '/tmp' });
    expect(record.status).toBe('running');
    expect(record.agentType).toBe('claude');
    expect(registry.get(record.id)).toEqual(record);
  });

  it('lists sessions with agentType/status filters', async () => {
    const a = await registry.create({ agentType: 'claude', workDir: '/tmp' });
    expect(registry.list({ agentType: 'claude' })).toHaveLength(1);
    expect(registry.list({ agentType: 'codex' })).toHaveLength(0);
    expect(registry.list({ status: 'running' }).map((r) => r.id)).toEqual([a.id]);
  });

  it('removes a session and calls adapter.destroy', async () => {
    const record = await registry.create({ agentType: 'claude', workDir: '/tmp' });
    await registry.remove(record.id);
    expect(() => registry.get(record.id)).toThrow();
    expect(adapter.destroyed).toContain(record.id);
  });

  it('persists sessions to a JSON snapshot and restores them, marking running sessions stopped', async () => {
    const record = await registry.create({ agentType: 'claude', workDir: '/tmp' });
    registry.flush(); // avoid depending on the 500ms save debounce in tests

    const snapshotPath = path.join(dataDir, 'sessions.json');
    expect(fs.existsSync(snapshotPath)).toBe(true);

    const restoredRegistry = new SessionRegistry({ claude: adapter, codex: adapter }, dataDir, new EventStore());
    const restored = restoredRegistry.get(record.id);
    expect(restored.status).toBe('stopped');
    expect(restored.lastError).toMatch(/restarted/i);
  });
});
