import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initialise } from '../../src/initCommand.js';
import { KeysError, parseKeysArgs, runKeys } from '../../src/keysCommand.js';
import { resolveAuthPolicy } from '../../src/lib/authPolicy.js';

const tty = { isTTY: false } as NodeJS.WriteStream;

describe('asr keys', () => {
  let dataDir: string;
  let mainToken: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-keys-cli-'));
    mainToken = initialise({ dataDir, newKey: false }).token!;
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const run = (...argv: string[]) => runKeys(parseKeysArgs(argv), dataDir, tty);

  it('lists keys and marks the main one', () => {
    const { text } = run();
    expect(text).toContain('Initial admin key');
    expect(text).toContain('main');
  });

  it('creates admin keys by default and webhook keys on request', () => {
    expect(run('create', 'desk').text).toMatch(/Created admin key "desk"/);
    expect(run('create', 'ci', '--webhook').text).toMatch(/Created webhook key "ci"/);
    const scopes = Object.fromEntries(resolveAuthPolicy(undefined, dataDir).listKeys().map((k) => [k.name, k.scope]));
    expect(scopes).toMatchObject({ desk: 'admin', ci: 'webhook' });
  });

  it('rotates by name, and the old value stops working', () => {
    const policy = resolveAuthPolicy(undefined, dataDir);
    const { text } = run('rotate', 'initial admin key');
    const token = /asr_[A-Za-z0-9_-]+/.exec(text)![0];
    expect(token).not.toBe(mainToken);
    const check = (t: string) => policy.authenticate({ headers: { authorization: `Bearer ${t}` } }).ok;
    expect(check(mainToken)).toBe(false);
    expect(check(token)).toBe(true);
  });

  it('never revokes the main key', () => {
    expect(() => run('revoke', 'Initial admin key')).toThrow(/main key/);
  });

  it('revokes other keys by id', () => {
    run('create', 'ci', '--webhook');
    const ci = resolveAuthPolicy(undefined, dataDir).listKeys().find((k) => k.name === 'ci')!;
    expect(run('revoke', ci.id).text).toContain('Revoked "ci"');
    expect(resolveAuthPolicy(undefined, dataDir).listKeys().map((k) => k.name)).toEqual(['Initial admin key']);
  });

  it('refuses bad input with a usable message', () => {
    expect(() => parseKeysArgs(['create'])).toThrow(KeysError);
    expect(() => parseKeysArgs(['revoke'])).toThrow(/exactly one/);
    expect(() => parseKeysArgs(['frobnicate'])).toThrow(/unknown keys command/);
    expect(() => run('rotate', 'nope')).toThrow(/no key/);
  });
});

describe('key cache', () => {
  it('sees keys another process writes, without a restart', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-cache-'));
    try {
      const router = resolveAuthPolicy(undefined, dataDir); // the running router
      expect(router.listKeys()).toHaveLength(0);
      const cli = resolveAuthPolicy(undefined, dataDir); // a separate `asr keys`
      const { token } = cli.createKey('from-cli', 'admin');
      expect(router.listKeys().map((k) => k.name)).toEqual(['from-cli']);
      // Rotation keeps the file the same size; it must still be noticed.
      const id = router.listKeys()[0].id;
      const rotated = cli.rotateKey(id)!;
      const ok = (t: string) => router.authenticate({ headers: { authorization: `Bearer ${t}` } }).ok;
      expect(ok(token)).toBe(false);
      expect(ok(rotated.token)).toBe(true);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
