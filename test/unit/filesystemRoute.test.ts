import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { buildServer } from '../../src/server.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';

describe('GET /fs/browse', () => {
  let dataDir: string;
  let browseRoot: string;
  let allowedRoot: string;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    // realpath because macOS resolves /tmp -> /private/tmp, and the allowlist
    // check compares real paths.
    allowedRoot = fs.realpathSync(os.tmpdir());
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-http-'));
    browseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-browse-'));
    fs.mkdirSync(path.join(browseRoot, 'zeta'));
    fs.mkdirSync(path.join(browseRoot, 'alpha'));
    fs.mkdirSync(path.join(browseRoot, '.hidden'));
    fs.writeFileSync(path.join(browseRoot, 'a-file.txt'), 'not a dir');

    app = buildServer({
      dataDir,
      allowedRoots: [allowedRoot],
      adapters: { claude: new MockAdapter(), codex: new CodexAdapter() },
    });
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(browseRoot, { recursive: true, force: true });
  });

  it('lists only visible subdirectories, sorted, with a parent path', async () => {
    const res = await request(app).get('/fs/browse').query({ path: browseRoot });
    expect(res.status).toBe(200);
    expect(res.body.path).toBe(path.resolve(browseRoot));
    expect(res.body.parent).toBe(path.dirname(path.resolve(browseRoot)));
    expect(res.body.entries).toEqual([
      { name: 'alpha', path: path.join(browseRoot, 'alpha'), hidden: false },
      { name: 'zeta', path: path.join(browseRoot, 'zeta'), hidden: false },
    ]);
  });

  it('includes dotfolders (flagged hidden) only when showHidden is set', async () => {
    const res = await request(app).get('/fs/browse').query({ path: browseRoot, showHidden: '1' });
    expect(res.status).toBe(200);
    expect(res.body.entries.map((e: { name: string }) => e.name)).toEqual(['.hidden', 'alpha', 'zeta']);
    expect(res.body.entries[0].hidden).toBe(true);
  });

  it('reports the permitted roots and the separator', async () => {
    const res = await request(app).get('/fs/browse').query({ path: browseRoot });
    expect(res.status).toBe(200);
    expect(res.body.separator).toBe(path.sep);
    // Roots are now the configured allowlist rather than every drive letter:
    // those are the only places the picker may actually go, and probing A:-Z:
    // leaked what is mounted.
    expect(res.body.roots).toEqual([allowedRoot]);
    // Every root must itself be browsable, otherwise the chips are dead ends.
    for (const root of res.body.roots) expect(fs.existsSync(root)).toBe(true);
  });

  it('blanks `home` when home is not inside the permitted roots', async () => {
    // The picker renders a "Home" shortcut from this field. Advertising a home
    // the API will refuse gives the user a button that always 403s — caught by
    // clicking it in a real browser.
    const res = await request(app).get('/fs/browse').query({ path: browseRoot });
    expect(res.status).toBe(200);
    expect(res.body.home).toBe('');
  });

  it('reports `home` when it IS inside the permitted roots', async () => {
    const homed = buildServer({
      dataDir,
      allowedRoots: [fs.realpathSync(os.homedir())],
      adapters: { claude: new MockAdapter(), codex: new CodexAdapter() },
    });
    const res = await request(homed).get('/fs/browse');
    expect(res.status).toBe(200);
    expect(res.body.home).toBe(os.homedir());
  });

  it('refuses a path outside the permitted roots', async () => {
    // The picker must not be usable to enumerate the whole filesystem, and it
    // must agree with POST /sessions about what is allowed.
    const outside = process.platform === 'win32' ? 'C:\\Windows' : '/etc';
    const res = await request(app).get('/fs/browse').query({ path: outside });
    expect(res.status).toBe(403);
  });

  it('reports no parent at the top of the allowlist, not at the drive root', async () => {
    // Otherwise the UI offers an "up" step that always 403s.
    const res = await request(app).get('/fs/browse').query({ path: allowedRoot });
    expect(res.status).toBe(200);
    expect(res.body.parent).toBeNull();
  });

  it('403s rather than 500s when the directory cannot be read', async () => {
    const denied = path.join(browseRoot, 'denied');
    fs.mkdirSync(denied);
    // Simulate the EPERM/EACCES that Windows reparse points and POSIX
    // mode-000 directories both produce on scandir.
    const spy = vi.spyOn(fsPromises, 'readdir').mockRejectedValueOnce(
      Object.assign(new Error('EPERM: operation not permitted, scandir'), { code: 'EPERM' }),
    );
    const res = await request(app).get('/fs/browse').query({ path: denied });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Permission denied/);
    spy.mockRestore();
  });

  it('defaults to the first permitted root when no path is given', async () => {
    // Was home; with a custom allowlist home may not be listable at all, so
    // defaulting there would open the picker on a 403.
    const res = await request(app).get('/fs/browse');
    expect(res.status).toBe(200);
    expect(res.body.path).toBe(allowedRoot);
  });

  it('400s for a path that does not exist', async () => {
    const res = await request(app).get('/fs/browse').query({ path: path.join(browseRoot, 'nope') });
    expect(res.status).toBe(400);
  });

  it('400s for a path that points at a file, not a directory', async () => {
    const res = await request(app).get('/fs/browse').query({ path: path.join(browseRoot, 'a-file.txt') });
    expect(res.status).toBe(400);
  });
});
