import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { assertAllowedDirectory, isInside, parseAllowedRoots } from '../../src/lib/workspaceRoots.js';
import { AccessDeniedError, ValidationError } from '../../src/lib/errors.js';
import { buildServer } from '../../src/server.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';

/**
 * POST /sessions spawns an agent with Bash and Edit at the caller's chosen
 * workDir. Before this, `workDir` was validated as `z.string().min(1)` — i.e.
 * the API would start an agent anywhere on the machine.
 */
describe('allowed roots', () => {
  let root: string;
  let inside: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'asr-roots-')));
    inside = path.join(root, 'project');
    fs.mkdirSync(inside);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('defaults to the home directory when unconfigured', () => {
    // Not "anywhere" (which is the hole being closed) and not "nothing"
    // (which makes a fresh install look broken).
    expect(parseAllowedRoots(undefined)).toEqual([os.homedir()]);
    expect(parseAllowedRoots('  ')).toEqual([os.homedir()]);
  });

  it('accepts a directory inside a root, returning the resolved path', () => {
    expect(assertAllowedDirectory(inside, [root])).toBe(fs.realpathSync(inside));
    expect(assertAllowedDirectory(root, [root])).toBe(root);
  });

  it('rejects a directory outside every root', () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'asr-outside-')));
    try {
      expect(() => assertAllowedDirectory(outside, [root])).toThrow(AccessDeniedError);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('rejects .. traversal out of a root', () => {
    expect(() => assertAllowedDirectory(path.join(inside, '..', '..'), [root])).toThrow(AccessDeniedError);
  });

  it('does not treat a sibling with a shared prefix as inside', () => {
    // The string-prefix bug: /home/anish-evil must not pass a /home/anish root.
    expect(isInside('/home/anish', '/home/anish-evil')).toBe(false);
    expect(isInside('/home/anish', '/home/anish/project')).toBe(true);
    expect(isInside('/home/anish', '/home/anish')).toBe(true);
  });

  it('rejects a symlink inside a root that points outside it', () => {
    // THE realpath BUG. path.resolve() would report the link's own path —
    // inside the root — and happily allow an agent to be spawned at the
    // target. This is the easiest way to get the check wrong.
    const target = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'asr-symtarget-')));
    const link = path.join(root, 'escape');
    try {
      fs.symlinkSync(target, link, 'junction');
    } catch {
      // Creating a link can need privileges on Windows; skip rather than
      // report a false pass.
      fs.rmSync(target, { recursive: true, force: true });
      return;
    }
    try {
      expect(() => assertAllowedDirectory(link, [root])).toThrow(AccessDeniedError);
    } finally {
      fs.rmSync(link, { recursive: true, force: true });
      fs.rmSync(target, { recursive: true, force: true });
    }
  });

  it('distinguishes a missing path from a refused one', () => {
    // The operator needs to tell a typo from a policy refusal.
    expect(() => assertAllowedDirectory(path.join(root, 'nope'), [root])).toThrow(ValidationError);
  });

  it('rejects a path that is a file, not a directory', () => {
    const file = path.join(root, 'a.txt');
    fs.writeFileSync(file, 'x');
    expect(() => assertAllowedDirectory(file, [root])).toThrow(ValidationError);
  });
});

describe('POST /sessions workDir enforcement', () => {
  let dataDir: string;
  let adapter: MockAdapter;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'asr-wd-')));
    adapter = new MockAdapter();
    app = buildServer({
      dataDir,
      allowedRoots: [dataDir],
      adapters: { claude: adapter, codex: new CodexAdapter() },
    });
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('creates a session inside a permitted root', async () => {
    const res = await request(app).post('/sessions').send({ agentType: 'claude', workDir: dataDir });
    expect(res.status).toBe(201);
  });

  it('403s for a workDir outside the permitted roots', async () => {
    const outside = process.platform === 'win32' ? 'C:\\Windows' : '/etc';
    const res = await request(app).post('/sessions').send({ agentType: 'claude', workDir: outside });
    expect(res.status).toBe(403);
  });

  it('400s for a workDir that does not exist', async () => {
    const res = await request(app)
      .post('/sessions')
      .send({ agentType: 'claude', workDir: path.join(dataDir, 'missing') });
    expect(res.status).toBe(400);
  });

  it('refuses before the adapter is asked to do anything', async () => {
    // The rejection must be synchronous and pre-spawn, not a 201 that flips to
    // error — and no agent-specific work may happen for a path we will refuse.
    const outside = process.platform === 'win32' ? 'C:\\Windows' : '/etc';
    await request(app).post('/sessions').send({ agentType: 'claude', workDir: outside });
    expect(adapter.created).toEqual([]);
  });
});
