import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CliUsageError,
  isEntrypoint,
  parseArgs,
  parseCommand,
  parseInitArgs,
  readVersion,
  startUsage,
  usage,
} from '../../src/cli.js';
import { initialise, renderInit } from '../../src/initCommand.js';

/**
 * The CLI's whole job is to turn flags into the env vars `config.ts` already
 * reads, before `config.ts` is ever imported. `parseArgs` is therefore a pure
 * function returning the env patch, so it is testable without spawning a
 * server or performing the dynamic import.
 */
describe('parseArgs', () => {
  it('accepts both --flag value and --flag=value', () => {
    expect(parseArgs(['--port', '1234']).env).toEqual({ ROUTER_PORT: '1234' });
    expect(parseArgs(['--port=1234']).env).toEqual({ ROUTER_PORT: '1234' });
  });

  it('produces no key for a flag that was not passed', () => {
    // This is what makes precedence flag > env > default: an absent flag must
    // not be able to clobber an env var the user exported themselves.
    const { env } = parseArgs(['--port', '1234']);
    expect(Object.keys(env)).toEqual(['ROUTER_PORT']);
    expect('ROUTER_DATA_DIR' in env).toBe(false);
  });

  it('maps every flag onto its env var', () => {
    const { env } = parseArgs([
      '--port',
      '4600',
      '--host',
      '0.0.0.0',
      '--callback-base-url',
      'https://router.example.com',
      '--channel-health-timeout-ms',
      '60000',
    ]);
    expect(env).toEqual({
      ROUTER_PORT: '4600',
      ROUTER_HOST: '0.0.0.0',
      ROUTER_CALLBACK_BASE_URL: 'https://router.example.com',
      ROUTER_CHANNEL_HEALTH_TIMEOUT_MS: '60000',
    });
  });

  it('resolves a relative --data-dir to an absolute path', () => {
    // A relative dataDir would otherwise be read against whatever cwd a
    // spawned subprocess inherits.
    const cwd = path.resolve('/tmp/example');
    const { env } = parseArgs(['--data-dir', './data'], cwd);
    expect(path.isAbsolute(env.ROUTER_DATA_DIR)).toBe(true);
    expect(env.ROUTER_DATA_DIR).toBe(path.join(cwd, 'data'));
  });

  it('leaves an already-absolute --data-dir alone', () => {
    const absolute = path.resolve('/var/router-data');
    expect(parseArgs(['--data-dir', absolute], path.resolve('/tmp')).env.ROUTER_DATA_DIR).toBe(absolute);
  });

  it('rejects a non-numeric --port', () => {
    // Today a bad ROUTER_PORT becomes NaN and only fails inside listen().
    expect(() => parseArgs(['--port', 'abc'])).toThrow(CliUsageError);
    expect(() => parseArgs(['--channel-health-timeout-ms', 'soon'])).toThrow(CliUsageError);
  });

  it('rejects an unknown flag rather than ignoring it', () => {
    expect(() => parseArgs(['--porrt', '1234'])).toThrow(/unknown option/);
  });

  it('rejects a flag with a missing value', () => {
    expect(() => parseArgs(['--port'])).toThrow(/requires a value/);
    expect(() => parseArgs(['--port='])).toThrow(/requires a value/);
    // A following flag must not be swallowed as this flag's value.
    expect(() => parseArgs(['--port', '--host'])).toThrow(/requires a value/);
  });

  it('recognises --help and --version', () => {
    expect(parseArgs(['--help']).help).toBe(true);
    expect(parseArgs(['-h']).help).toBe(true);
    expect(parseArgs(['--version']).version).toBe(true);
    expect(parseArgs(['-v']).version).toBe(true);
  });
});

describe('cli metadata', () => {
  it('reads the version from the package relative to the module, not cwd', () => {
    expect(readVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('keeps the shebang on line 1, in source and in any existing build', () => {
    // npm's bin shim on POSIX execs the file directly, so losing the shebang
    // breaks a global install in a way nothing else here would catch. tsc
    // preserves it, so the built file is only checked when it is present —
    // that keeps the test honest without making it depend on a build step.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = fs.readFileSync(path.join(here, '../../src/cli.ts'), 'utf-8');
    expect(source.startsWith('#!/usr/bin/env node\n')).toBe(true);

    const built = path.join(here, '../../dist/cli.js');
    if (fs.existsSync(built)) {
      expect(fs.readFileSync(built, 'utf-8').startsWith('#!/usr/bin/env node')).toBe(true);
    }
  });

  it('documents every flag it accepts', () => {
    const text = startUsage();
    for (const flag of [
      '--port',
      '--host',
      '--data-dir',
      '--callback-base-url',
      '--channel-health-timeout-ms',
    ]) {
      expect(text, flag).toContain(flag);
    }
  });
});

describe('isEntrypoint', () => {
  it('matches when the command is run through a symlink to the file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-cli-'));
    try {
      const target = path.join(dir, 'cli.js');
      fs.writeFileSync(target, '');
      const link = path.join(dir, 'link');
      // A directory junction needs no admin rights on Windows, so test through
      // a linked folder the way npm link and global installs do.
      fs.symlinkSync(dir, link, 'junction');
      expect(isEntrypoint(path.join(link, 'cli.js'), pathToFileURL(target).href)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not match another file, or no argv at all', () => {
    expect(isEntrypoint(undefined, import.meta.url)).toBe(false);
    expect(isEntrypoint(process.execPath, import.meta.url)).toBe(false);
  });
});

describe('commands', () => {
  it('shows help for bare asr instead of starting anything', () => {
    expect(parseCommand([])).toEqual({ kind: 'help' });
    expect(usage()).toContain('asr init');
    expect(usage()).toContain('asr start');
  });

  it('routes init and start with their own arguments', () => {
    expect(parseCommand(['init', '--new-key'])).toEqual({ kind: 'init', argv: ['--new-key'] });
    expect(parseCommand(['start', '--port', '4600'])).toEqual({ kind: 'start', argv: ['--port', '4600'] });
    expect(parseCommand(['-v'])).toEqual({ kind: 'version' });
  });

  it('points a bare flag at asr start rather than guessing', () => {
    expect(() => parseCommand(['--port', '4600'])).toThrow(/asr start --port 4600/);
    expect(() => parseCommand(['serve'])).toThrow(/unknown command/);
  });

  it('parses init options', () => {
    expect(parseInitArgs(['--new-key', '--data-dir', 'x'], path.resolve('/tmp'))).toEqual({
      newKey: true,
      help: false,
      dataDir: path.resolve('/tmp', 'x'),
    });
    expect(() => parseInitArgs(['--port', '1'])).toThrow(/unknown option/);
  });
});

describe('asr init', () => {
  const plain = { brand: (s: string) => s, dim: (s: string) => s, bold: (s: string) => s, ok: (s: string) => s, warn: (s: string) => s };

  it('creates the first admin key once, then leaves the setup alone', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-init-'));
    try {
      const first = initialise({ dataDir, newKey: false });
      expect(first.token).toBeTruthy();
      expect(first.alreadySetUp).toBe(false);
      const text = renderInit(first, { dataDir, newKey: false, port: 4500 }, plain);
      expect(text).toContain(first.token!);
      expect(text).toContain('asr start');

      const again = initialise({ dataDir, newKey: false });
      expect(again.token).toBeUndefined();
      expect(again.alreadySetUp).toBe(true);
      expect(renderInit(again, { dataDir, newKey: false, port: 4500 }, plain)).toContain('--new-key');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('mints another admin key with --new-key', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-init-'));
    try {
      const first = initialise({ dataDir, newKey: false });
      const second = initialise({ dataDir, newKey: true });
      expect(second.token).toBeTruthy();
      expect(second.token).not.toBe(first.token);
      expect(second.keyCount).toBe(2);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
