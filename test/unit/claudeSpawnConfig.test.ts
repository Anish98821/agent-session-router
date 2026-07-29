import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeMcpConfig } from '../../src/adapters/claude/mcpConfig.js';
import { AUTO_DIALOGS, toPlainText } from '../../src/adapters/claude/processManager.js';

/**
 * Both suites below pin fixes for bugs that made sessions fail depending on
 * *which folder* they were created in — the router only worked when the
 * workDir happened to be this repo, or a folder Claude had already trusted.
 */

describe('writeMcpConfig', () => {
  let sessionDir: string;

  beforeEach(() => {
    sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-mcp-'));
  });

  afterEach(() => {
    fs.rmSync(sessionDir, { recursive: true, force: true });
  });

  function writeAndRead() {
    const { path: configPath } = writeMcpConfig(sessionDir, {
      sessionId: 'sess_test',
      channelPort: 12345,
      callbackBaseUrl: 'http://127.0.0.1:4500',
    });
    return JSON.parse(fs.readFileSync(configPath, 'utf-8')).mcpServers['router-channel'];
  }

  it('uses no bare module specifiers, since the subprocess runs with cwd = the session workDir', () => {
    const server = writeAndRead();
    // A bare 'tsx/esm' resolves against the spawned process's cwd, which is
    // the user's chosen workDir — so it only resolved inside this repo.
    expect(server.args).not.toContain('tsx/esm');
    for (const arg of server.args as string[]) {
      if (arg.startsWith('--')) continue;
      const isAbsolute = path.isAbsolute(arg) || arg.startsWith('file://');
      expect(isAbsolute, `arg is not cwd-independent: ${arg}`).toBe(true);
    }
  });

  it('points at entrypoints that actually exist on disk', () => {
    const server = writeAndRead();
    expect(fs.existsSync(server.command)).toBe(true);
    for (const arg of server.args as string[]) {
      if (arg.startsWith('--')) continue;
      const filePath = arg.startsWith('file://') ? new URL(arg) : arg;
      expect(fs.existsSync(filePath), `missing entrypoint: ${arg}`).toBe(true);
    }
  });
});

describe('interactive dialog auto-accept', () => {
  // Captured verbatim from a real pty stream (Claude Code v2.1.220). The TUI
  // renders inter-word gaps as cursor-forward escapes rather than spaces,
  // which is why matching runs through toPlainText() first.
  const TRUST_PROMPT_RAW =
    '\u001b[?25lAccessing\u001b[1Cworkspace:C:\\Users\\anish\\Documents' +
    'Quick\u001b[1Csafety\u001b[1Ccheck:\u001b[1CIs\u001b[1Cthis\u001b[1Ca\u001b[1Cproject\u001b[1Cyou\u001b[1Ccreated\u001b[1Cor\u001b[1Cone\u001b[1Cyou\u001b[1Ctrust?' +
    '\u001b[3;3H1.\u001b[1CYes,\u001b[1CI\u001b[1Ctrust\u001b[1Cthis\u001b[1Cfolder2.\u001b[1CNo,\u001b[1Cexit';

  const DEV_CHANNELS_PROMPT_RAW =
    'WARNING:\u001b[1CLoading\u001b[1Cdevelopment\u001b[1Cchannels' +
    '\u001b[5;3H1.\u001b[1CI\u001b[1Cam\u001b[1Cusing\u001b[1Cthis\u001b[1Cfor\u001b[1Clocal\u001b[1Cdevelopment2.\u001b[1CExit';

  function firedDialogs(raw: string): string[] {
    const buffer = toPlainText(raw);
    return AUTO_DIALOGS.filter((d) => d.markers.some((m) => buffer.includes(m))).map((d) => d.name);
  }

  it('matches the current workspace-trust prompt wording', () => {
    // This is the regression: the prompt was reworded away from "Do you trust
    // the files in this folder", auto-accept silently stopped firing, and any
    // session in a not-yet-trusted folder hung until the health check failed.
    expect(firedDialogs(TRUST_PROMPT_RAW)).toContain('workspace trust');
  });

  it('still matches the pre-2.1.220 workspace-trust wording', () => {
    expect(firedDialogs('Do you trust the files in this folder?')).toContain('workspace trust');
  });

  it('matches the development-channels warning', () => {
    expect(firedDialogs(DEV_CHANNELS_PROMPT_RAW)).toContain('development channels warning');
  });

  it('does not fire on unrelated output', () => {
    expect(firedDialogs('Welcome to Claude Code\u001b[2J> ready')).toEqual([]);
  });
});
