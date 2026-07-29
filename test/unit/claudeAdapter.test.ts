import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnClaudeSession = vi.hoisted(() => vi.fn());
// PTY_COLS/PTY_ROWS are the real module's spawn dimensions, re-exported here
// because the adapter reads them to size a newly attached terminal.
vi.mock('../../src/adapters/claude/processManager.js', () => ({
  spawnClaudeSession,
  PTY_COLS: 120,
  PTY_ROWS: 40,
}));

import { ClaudeAdapter } from '../../src/adapters/claude/ClaudeAdapter.js';

/** Minimal stand-in for node-pty's IPty. `onData`/`onExit` are captured from
 * the spawn options rather than the pty itself, matching how the adapter
 * wires them up. */
function fakePty() {
  return { pid: 4242, kill: vi.fn(), write: vi.fn(), onData: vi.fn(), onExit: vi.fn() };
}

describe('ClaudeAdapter.create', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-claude-'));
    spawnClaudeSession.mockReset();
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('kills the spawned process when the channel never becomes healthy', async () => {
    const pty = fakePty();
    spawnClaudeSession.mockReturnValue(pty);
    // Nothing ever binds the port, so the health poll runs to its deadline.
    const adapter = new ClaudeAdapter(dataDir, 'http://127.0.0.1:4500', 600);

    await expect(adapter.create({ agentType: 'claude', workDir: dataDir }, 'sess_timeout')).rejects.toThrow(
      /did not become healthy/,
    );
    // Without this the pty is orphaned: it was never recorded in `states`, so
    // destroy() can't reach it either.
    expect(pty.kill).toHaveBeenCalledTimes(1);
  });

  it('fails fast, without waiting out the timeout, when the process exits early', async () => {
    const pty = fakePty();
    spawnClaudeSession.mockImplementation((options: { onExit?: (code: number) => void }) => {
      // Simulate the CLI dying right after spawn (bad workDir, auth prompt, …).
      setTimeout(() => options.onExit?.(1), 10);
      return pty;
    });
    const adapter = new ClaudeAdapter(dataDir, 'http://127.0.0.1:4500', 30_000);

    const startedAt = Date.now();
    await expect(adapter.create({ agentType: 'claude', workDir: dataDir }, 'sess_exit')).rejects.toThrow(
      /exited before the channel subprocess/,
    );
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    // Already dead — nothing to kill.
    expect(pty.kill).not.toHaveBeenCalled();
  });

  it('surfaces the CLI output tail in the failure, so the cause is diagnosable', async () => {
    const pty = fakePty();
    spawnClaudeSession.mockImplementation((options: { onData?: (chunk: string) => void }) => {
      options.onData?.('Do you trust the files in this folder?');
      return pty;
    });
    const adapter = new ClaudeAdapter(dataDir, 'http://127.0.0.1:4500', 600);

    await expect(adapter.create({ agentType: 'claude', workDir: dataDir }, 'sess_diag')).rejects.toThrow(
      /Do you trust the files in this folder/,
    );
  });
});
