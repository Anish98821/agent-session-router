import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeMcpConfig } from '../../src/adapters/claude/mcpConfig.js';
import {
  AUTO_DIALOGS,
  buildClaudeArgs,
  buildClaudeEnv,
  findClaudeCommand,
  toPlainText,
} from '../../src/adapters/claude/processManager.js';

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

describe('claude CLI args', () => {
  const base = { mcpConfigPath: 'C:\\data\\sessions\\sess_1\\.mcp.json', claudeSessionId: 'uuid-1234' };

  it('names the conversation up front on a fresh session', () => {
    // Without --session-id the CLI picks its own id and the only way to learn
    // it is to scrape the TUI — which is what makes resume possible at all.
    const args = buildClaudeArgs(base);
    expect(args).toContain('--session-id');
    expect(args[args.indexOf('--session-id') + 1]).toBe('uuid-1234');
    expect(args).not.toContain('--resume');
  });

  it('always passes an explicit id to --resume', () => {
    // A bare `--resume` opens the interactive session picker and waits. From
    // the router's side that is indistinguishable from the trust-prompt hang:
    // the channel never binds and the health check burns its full timeout.
    const args = buildClaudeArgs({ ...base, resume: true });
    const idx = args.indexOf('--resume');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(args[idx + 1]).toBe('uuid-1234');
    expect(args).not.toContain('--session-id');
  });

  it('keeps the channel wiring identical across create and resume', () => {
    // A resumed session that lost --mcp-config or the pre-approved reply tool
    // would come up looking healthy and then deadlock on the first event.
    const fresh = buildClaudeArgs(base);
    const resumed = buildClaudeArgs({ ...base, resume: true });
    for (const args of [fresh, resumed]) {
      expect(args).toContain('--mcp-config');
      expect(args[args.indexOf('--mcp-config') + 1]).toBe(base.mcpConfigPath);
      expect(args).toContain('--allowedTools');
      expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__router-channel__reply');
      expect(args).not.toContain('--dangerously-skip-permissions');
    }
  });
});

describe('claude spawn environment', () => {
  it('drops an inherited CLAUDE_CODE_CHILD_SESSION marker', () => {
    // Claude Code sets this in the env of processes it spawns, and a session
    // that inherits it runs with transcript saving OFF. If the router is
    // started from inside a Claude Code session, every agent it spawns would
    // silently write no transcript — and resume would have nothing to resume.
    const env = buildClaudeEnv({ PATH: '/usr/bin', CLAUDE_CODE_CHILD_SESSION: '1' });
    expect(env.CLAUDE_CODE_CHILD_SESSION).toBeUndefined();
    expect(env.PATH).toBe('/usr/bin');
  });

  it('leaves an env with no marker alone', () => {
    expect(buildClaudeEnv({ PATH: '/usr/bin' }).PATH).toBe('/usr/bin');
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

/**
 * node-pty does not walk PATH or apply PATHEXT — it opens the exact name it is
 * given. The old resolver called `where claude`, threw the output away and
 * returned the bare string `claude`, which worked only for as long as an
 * extensionless `claude` file happened to sit in a PATH directory. When an
 * update left only `claude.exe` behind, every spawn died with `File not found:`
 * and every new session failed to start.
 *
 * So the invariant is not "we found something" but "what we return is a file
 * that can actually be executed".
 */
describe('findClaudeCommand', () => {
  const isWindows = process.platform === 'win32';
  const exeName = isWindows ? 'claude.exe' : 'claude';
  let binDir: string;
  const saved: Record<string, string | undefined> = {};

  /** PATHEXT is conventionally uppercase, so the resolved name can be
   * `claude.EXE`. That opens the same file on a case-insensitive filesystem —
   * what matters is that it points at the right one. */
  const samePath = (a: string, b: string) =>
    isWindows ? a.toLowerCase() === b.toLowerCase() : a === b;

  beforeEach(() => {
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-bin-'));
    for (const key of ['PATH', 'PATHEXT', 'HOME', 'USERPROFILE']) saved[key] = process.env[key];
    // Point the known-install fallbacks at an empty directory so the machine's
    // real Claude install can't satisfy a test about not finding one.
    process.env.HOME = binDir;
    process.env.USERPROFILE = binDir;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(binDir, { recursive: true, force: true });
  });

  function installFakeClaude(fileName: string) {
    const target = path.join(binDir, fileName);
    fs.writeFileSync(target, '');
    if (!isWindows) fs.chmodSync(target, 0o755);
    process.env.PATH = binDir;
    return target;
  }

  it('resolves to an absolute path to a real file', () => {
    const target = installFakeClaude(exeName);
    const resolved = findClaudeCommand();

    expect(path.isAbsolute(resolved)).toBe(true);
    expect(fs.statSync(resolved).isFile()).toBe(true);
    expect(samePath(resolved, target)).toBe(true);
  });

  it.runIf(isWindows)('appends the executable extension when only claude.exe exists', () => {
    // The regression itself: `where claude` succeeds here, but neither the bare
    // name nor an extensionless absolute path is spawnable.
    const target = installFakeClaude('claude.exe');
    expect(fs.existsSync(path.join(binDir, 'claude'))).toBe(false);

    expect(samePath(findClaudeCommand(), target)).toBe(true);
  });

  it.runIf(isWindows)('honours PATHEXT ordering', () => {
    fs.writeFileSync(path.join(binDir, 'claude.cmd'), '');
    fs.writeFileSync(path.join(binDir, 'claude.exe'), '');
    process.env.PATH = binDir;
    process.env.PATHEXT = '.CMD;.EXE';

    expect(samePath(findClaudeCommand(), path.join(binDir, 'claude.cmd'))).toBe(true);
  });

  it('falls back to the bare name when nothing is installed', () => {
    process.env.PATH = binDir;
    expect(findClaudeCommand()).toBe('claude');
  });
});
