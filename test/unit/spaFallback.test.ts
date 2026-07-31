import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildServer } from '../../src/server.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';

/**
 * The SPA fallback makes `/settings` survive a refresh, a deep link and Back.
 * It is also the easiest thing in this server to get subtly wrong, in three
 * ways that all *look* fine in a browser.
 */
describe('SPA fallback', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-spa-'));
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  function server(authToken?: string) {
    return buildServer({
      dataDir,
      authToken,
      adapters: { claude: new MockAdapter(), codex: new CodexAdapter() },
    });
  }

  it('does NOT swallow an unknown API path — it still 404s', async () => {
    // Registered after every router, so this only fires when nothing matched,
    // and it declines anything that does not want HTML. Without both, a typo'd
    // endpoint would return 200 + index.html and an API client would be left
    // parsing a web page.
    const res = await request(server()).get('/sessions/sess_x/nope').set('accept', 'application/json');
    expect(res.status).toBe(404);
    expect(res.text).not.toMatch(/<div id="root">/);
  });

  it('does not intercept /internal, whose 404s are read by a subprocess', async () => {
    const res = await request(server())
      .get('/internal/adapters/claude/sess_x/reply')
      .set('accept', 'text/html');
    expect(res.status).toBe(404);
    expect(res.text).not.toMatch(/<div id="root">/);
  });

  it('serves the login form and NOT the app bundle to an unauthenticated visitor', async () => {
    // The fallback sits behind the auth gate exactly like express.static. In
    // front of it, it would hand the bundle to anyone — undoing the whole point
    // of mounting auth before the static middleware.
    const res = await request(server('a-secret')).get('/settings').set('accept', 'text/html');
    expect(res.status).toBe(401);
    expect(res.text).toContain('<form');
    expect(res.text).not.toMatch(/<script[^>]+src="\/assets/);
  });

  it('still refuses an unauthenticated API call under a UI-looking path', async () => {
    const res = await request(server('a-secret')).get('/settings').set('accept', 'application/json');
    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toMatch(/json/);
  });
});
