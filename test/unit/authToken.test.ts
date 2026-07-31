import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildServer } from '../../src/server.js';
import { attachTerminalSocket } from '../../src/routes/terminal.js';
import { AUTH_COOKIE } from '../../src/lib/auth.js';
import { AuthPolicy, resolveAuthPolicy } from '../../src/lib/authPolicy.js';
import { TokenStore } from '../../src/lib/tokenStore.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'asr-token-'));
}

function freshAdapters() {
  return { claude: new MockAdapter(), codex: new CodexAdapter() };
}

describe('token store', () => {
  let dataDir: string;
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  beforeEach(() => {
    dataDir = tmpDir();
  });

  it('never writes the plaintext to disk', () => {
    const store = new TokenStore(dataDir);
    const token = 'a-very-secret-value';
    store.write(token);
    const raw = fs.readFileSync(path.join(dataDir, 'auth.json'), 'utf-8');
    expect(raw).not.toContain(token);
    expect(store.read()?.hash).toHaveLength(64);
  });

  it('treats a truncated or hand-edited file as no token at all', () => {
    const store = new TokenStore(dataDir);
    store.write('x');
    // Half-enabled auth — a file present but unusable — would be a router that
    // rejects every credential with no way to fix it from the UI.
    fs.writeFileSync(path.join(dataDir, 'auth.json'), '{"hash":');
    expect(store.read()).toBeUndefined();
  });
});

describe('auth policy precedence', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = tmpDir();
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it('is off when nothing is configured', () => {
    const policy = resolveAuthPolicy(undefined, dataDir);
    expect(policy.required).toBe(false);
    expect(policy.source).toBe('none');
    expect(policy.canRotate).toBe(true);
  });

  it('refuses to rotate a token the deployment set', () => {
    // The whole point: a UI that could override ROUTER_AUTH_TOKEN would be a
    // second source of truth for the router's own secret.
    const policy = resolveAuthPolicy('from-the-env', dataDir);
    expect(policy.source).toBe('env');
    expect(policy.canRotate).toBe(false);
    expect(() => policy.rotate()).toThrow(/ROUTER_AUTH_TOKEN/);
    expect(() => policy.disable()).toThrow(/ROUTER_AUTH_TOKEN/);
  });

  it('ignores a stored token entirely when the env sets one', () => {
    new TokenStore(dataDir).write('stored-one');
    const policy = resolveAuthPolicy('from-the-env', dataDir);
    expect(policy.verify('from-the-env')).toBe(true);
    expect(policy.verify('stored-one')).toBe(false);
  });

  it('rotation invalidates the previous token', () => {
    const policy = resolveAuthPolicy(undefined, dataDir);
    const first = policy.rotate().token;
    expect(policy.verify(first)).toBe(true);
    const second = policy.rotate().token;
    expect(policy.verify(second)).toBe(true);
    expect(policy.verify(first)).toBe(false);
  });

  it('mints tokens that are unguessable and distinct', () => {
    const policy = new AuthPolicy(undefined, new TokenStore(dataDir));
    const tokens = new Set(Array.from({ length: 20 }, () => policy.rotate().token));
    expect(tokens.size).toBe(20);
    for (const t of tokens) expect(t.length).toBeGreaterThanOrEqual(32);
  });
});

describe('POST /auth/token', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    dataDir = tmpDir();
    app = buildServer({ dataDir, adapters: freshAdapters() });
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it('bootstraps the first token, then demands it everywhere', async () => {
    expect((await request(app).get('/sessions')).status).toBe(200);

    const created = await request(app).post('/auth/token');
    expect(created.status).toBe(201);
    const token = created.body.token as string;
    expect(token).toBeTruthy();
    expect(created.body.rotated).toBe(false);

    // The route is not in PUBLIC_PATHS — it was only reachable because auth
    // was off. With a token set it must be gated like anything else.
    expect((await request(app).get('/sessions')).status).toBe(401);
    expect((await request(app).post('/auth/token')).status).toBe(401);
    expect(
      (await request(app).get('/sessions').set('authorization', `Bearer ${token}`)).status,
    ).toBe(200);
  });

  it('re-issues the caller cookie so rotating does not sign the operator out', async () => {
    const first = (await request(app).post('/auth/token')).body.token as string;

    const rotated = await request(app).post('/auth/token').set('authorization', `Bearer ${first}`);
    expect(rotated.status).toBe(201);
    expect(rotated.body.rotated).toBe(true);
    const next = rotated.body.token as string;

    const cookie = String(rotated.headers['set-cookie']);
    expect(cookie).toContain(`${AUTH_COOKIE}=${next}`);
    expect(cookie).toMatch(/HttpOnly/i);

    // The old credential is dead the instant the new one exists.
    expect((await request(app).get('/sessions').set('authorization', `Bearer ${first}`)).status).toBe(401);
    expect((await request(app).get('/sessions').set('authorization', `Bearer ${next}`)).status).toBe(200);
  });

  it('reports source and rotatability so the UI never shows a dead button', async () => {
    const before = await request(app).get('/auth/status');
    expect(before.body).toMatchObject({ required: false, source: 'none', canRotate: true });

    const token = (await request(app).post('/auth/token')).body.token as string;
    const after = await request(app).get('/auth/status').set('authorization', `Bearer ${token}`);
    expect(after.body).toMatchObject({ required: true, source: 'stored', canRotate: true });
    expect(after.body.createdAt).toBeTruthy();
    // Never the token, and never the hash.
    expect(JSON.stringify(after.body)).not.toContain(token);
  });

  it('refuses to rotate an env-provided token', async () => {
    const envApp = buildServer({ dataDir, authToken: 'from-the-env', adapters: freshAdapters() });
    const res = await request(envApp).post('/auth/token').set('authorization', 'Bearer from-the-env');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/ROUTER_AUTH_TOKEN/);

    const status = await request(envApp).get('/auth/status');
    expect(status.body).toMatchObject({ required: true, source: 'env', canRotate: false });
  });

  it('survives a restart — the token is on disk, not in memory', async () => {
    const token = (await request(app).post('/auth/token')).body.token as string;
    const restarted = buildServer({ dataDir, adapters: freshAdapters() });
    expect((await request(restarted).get('/sessions')).status).toBe(401);
    expect(
      (await request(restarted).get('/sessions').set('authorization', `Bearer ${token}`)).status,
    ).toBe(200);
  });

  it('turns auth off again and clears the cookie', async () => {
    const token = (await request(app).post('/auth/token')).body.token as string;
    const res = await request(app).delete('/auth/token').set('authorization', `Bearer ${token}`);
    expect(res.status).toBe(204);
    expect(String(res.headers['set-cookie'])).toContain(`${AUTH_COOKIE}=`);
    expect((await request(app).get('/sessions')).status).toBe(200);
  });

  it('logs in with a generated token and gets a working cookie', async () => {
    const token = (await request(app).post('/auth/token')).body.token as string;
    const login = await request(app).post('/login').type('form').send({ token });
    expect(login.status).toBe(302);
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    expect((await request(app).get('/sessions').set('cookie', cookie)).status).toBe(200);
  });
});

/**
 * The regression that matters here, and the reason AuthPolicy is an object
 * rather than a captured string.
 *
 * `attachTerminalSocket` captures the gate once at startup. When the gate held
 * a `token: string`, a rotation would have updated the Express middleware and
 * left the WebSocket upgrade — an interactive shell into an agent — still
 * accepting the OLD token. Same two-call-sites trap as the original auth work,
 * one refactor later.
 */
describe('a rotated token is effective on the WebSocket upgrade', () => {
  let dataDir: string;
  let server: http.Server;
  let port: number;
  let app: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    dataDir = tmpDir();
    app = buildServer({ dataDir, adapters: freshAdapters() });
    server = http.createServer(app);
    attachTerminalSocket(server, app.locals.registry, app.locals.adapters, app.locals.authGate);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function upgradeStatus(headers: Record<string, string> = {}): Promise<number> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/sessions/sess_anything/terminal`, { headers });
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
        ws.terminate();
      });
      ws.on('open', () => {
        ws.close();
        reject(new Error('upgrade succeeded but should have been refused'));
      });
      ws.on('error', reject);
    });
  }

  it('accepts the new token and refuses the old one', async () => {
    const first = (await request(app).post('/auth/token')).body.token as string;
    // 404 means auth passed and it reached the session lookup.
    await expect(upgradeStatus({ authorization: `Bearer ${first}` })).resolves.toBe(404);

    const second = (await request(app).post('/auth/token').set('authorization', `Bearer ${first}`))
      .body.token as string;

    await expect(upgradeStatus({ authorization: `Bearer ${first}` })).resolves.toBe(401);
    await expect(upgradeStatus({ authorization: `Bearer ${second}` })).resolves.toBe(404);
  });

  it('starts refusing unauthenticated upgrades the moment the first token exists', async () => {
    // Before: no token, so the socket is open — matching the REST surface.
    await expect(upgradeStatus()).resolves.toBe(404);
    await request(app).post('/auth/token');
    await expect(upgradeStatus()).resolves.toBe(401);
  });
});
