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
import { resolveAuthPolicy, scopeAllows } from '../../src/lib/authPolicy.js';
import { keyIdFromToken, TokenStore, hashToken } from '../../src/lib/tokenStore.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'asr-keys-'));
}

function freshAdapters() {
  return { claude: new MockAdapter(), codex: new CodexAdapter() };
}

/** Creates a key, returning its plaintext token. */
async function createKey(
  app: ReturnType<typeof buildServer>,
  name: string,
  scope: 'admin' | 'webhook',
  auth?: string,
): Promise<{ token: string; id: string }> {
  const req = request(app).post('/auth/keys').send({ name, scope });
  if (auth) req.set('authorization', `Bearer ${auth}`);
  const res = await req;
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { token: res.body.token, id: res.body.key.id };
}

describe('token format', () => {
  it('parses the key id with indexOf, not split', () => {
    // The base64url secret can contain underscores. split('_') would produce
    // four parts for a perfectly valid token and mis-parse it.
    expect(keyIdFromToken('asr_abcd1234_seg_ment-with_underscores')).toBe('abcd1234');
    expect(keyIdFromToken('asr_abcd1234_plain')).toBe('abcd1234');
    // Anything not in this shape is a legacy or bogus token — no id.
    expect(keyIdFromToken('nope')).toBeUndefined();
    expect(keyIdFromToken('asr_noSecret')).toBeUndefined();
    expect(keyIdFromToken('asr__leadingsep')).toBeUndefined();
  });
});

describe('scopeAllows', () => {
  it('lets admin everywhere and confines webhook to posting one event', () => {
    for (const [method, p] of [
      ['GET', '/sessions'],
      ['POST', '/sessions'],
      ['GET', '/sessions/sess_1/terminal'],
      ['GET', '/fs/browse'],
      ['POST', '/auth/keys'],
    ] as const) {
      expect(scopeAllows('admin', method, p), `admin ${method} ${p}`).toBe(true);
      expect(scopeAllows('webhook', method, p), `webhook ${method} ${p}`).toBe(false);
    }
    expect(scopeAllows('webhook', 'POST', '/webhooks/sess_1')).toBe(true);
    // Not the collection, and not a nested path that merely starts the same.
    expect(scopeAllows('webhook', 'POST', '/webhooks')).toBe(false);
    expect(scopeAllows('webhook', 'POST', '/webhooks/sess_1/extra')).toBe(false);
    expect(scopeAllows('webhook', 'GET', '/webhooks/sess_1')).toBe(false);
  });
});

describe('key store', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = tmpDir();
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it('never writes a plaintext token to disk', () => {
    const policy = resolveAuthPolicy(undefined, dataDir);
    const { token } = policy.createKey('laptop', 'admin');
    const raw = fs.readFileSync(path.join(dataDir, 'auth.json'), 'utf-8');
    expect(raw).not.toContain(token);
    expect(raw).toContain(hashToken(token));
  });

  it('keeps a v1 single-token file working after the upgrade', () => {
    // The upgrade trap: v1 tokens carry no embedded id, so a migration that
    // only knew how to do an id lookup would silently lock the operator out of
    // their own router on a routine update.
    const legacyToken = 'a-token-minted-by-the-old-format';
    fs.writeFileSync(
      path.join(dataDir, 'auth.json'),
      JSON.stringify({ hash: hashToken(legacyToken), algo: 'sha256', createdAt: new Date().toISOString() }),
    );

    const policy = resolveAuthPolicy(undefined, dataDir);
    expect(policy.required).toBe(true);
    expect(policy.verify(legacyToken)).toBe(true);
    expect(policy.verify('something-else')).toBe(false);
    // And it presents as a normal admin key so the UI can show and revoke it.
    expect(policy.listKeys()).toHaveLength(1);
    expect(policy.listKeys()[0].scope).toBe('admin');
  });

  it('treats a truncated or hand-edited file as no keys at all', () => {
    fs.writeFileSync(path.join(dataDir, 'auth.json'), '{"keys":');
    expect(resolveAuthPolicy(undefined, dataDir).required).toBe(false);
  });

  it('throttles lastUsedAt writes rather than writing on every request', () => {
    const store = new TokenStore(dataDir);
    const policy = resolveAuthPolicy(undefined, dataDir);
    const { key } = policy.createKey('probe', 'admin');

    // The first touch after startup writes through, so lastUsedAt becomes
    // accurate straight after a restart. Everything inside the window then
    // stays in memory — otherwise the webui's 3s poll is a write amplifier.
    store.touch(key.id, Date.now(), 60_000);
    const after1 = fs.statSync(path.join(dataDir, 'auth.json')).mtimeMs;
    for (let i = 0; i < 50; i += 1) store.touch(key.id, Date.now(), 60_000);
    expect(fs.statSync(path.join(dataDir, 'auth.json')).mtimeMs).toBe(after1);
    // But the value is still readable in-process.
    expect(store.read().find((k) => k.id === key.id)?.lastUsedAt).toBeTruthy();
  });
});

describe('key management API', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    dataDir = tmpDir();
    app = buildServer({ dataDir, adapters: freshAdapters() });
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it('bootstraps the first key, then demands one everywhere', async () => {
    expect((await request(app).get('/sessions')).status).toBe(200);

    const { token } = await createKey(app, 'laptop', 'admin');
    expect(token.startsWith('asr_')).toBe(true);

    expect((await request(app).get('/sessions')).status).toBe(401);
    expect((await request(app).post('/auth/keys').send({ name: 'x', scope: 'admin' })).status).toBe(401);
    expect((await request(app).get('/sessions').set('authorization', `Bearer ${token}`)).status).toBe(200);
  });

  it('revokes one key without disturbing the others', async () => {
    const admin = await createKey(app, 'laptop', 'admin');
    const ci = await createKey(app, 'github-actions', 'webhook', admin.token);
    const probe = await createKey(app, 'uptime', 'webhook', admin.token);

    const res = await request(app)
      .delete(`/auth/keys/${ci.id}`)
      .set('authorization', `Bearer ${admin.token}`);
    expect(res.status).toBe(204);

    // The revoked one is dead; the untouched ones are not. This is the whole
    // point of the feature — rotation used to lock out every sender at once.
    expect((await request(app).post(`/webhooks/sess_x`).set('authorization', `Bearer ${ci.token}`)).status).toBe(401);
    expect((await request(app).get('/sessions').set('authorization', `Bearer ${admin.token}`)).status).toBe(200);
    const list = await request(app).get('/auth/keys').set('authorization', `Bearer ${probe.token}`);
    // ...though a webhook key cannot read the key list.
    expect(list.status).toBe(403);
  });

  it('never revokes the main key, only other keys', async () => {
    // The oldest admin key is the main one when none is flagged (older setups).
    const main = await createKey(app, 'main', 'admin');
    await createKey(app, 'ci', 'webhook', main.token);

    const res = await request(app)
      .delete(`/auth/keys/${main.id}`)
      .set('authorization', `Bearer ${main.token}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/main key/i);
    expect((await request(app).get('/sessions').set('authorization', `Bearer ${main.token}`)).status).toBe(200);

    // Not even with another admin key around.
    const second = await createKey(app, 'desktop', 'admin', main.token);
    expect(
      (await request(app).delete(`/auth/keys/${main.id}`).set('authorization', `Bearer ${second.token}`)).status,
    ).toBe(409);
    // The other admin key is revocable.
    expect(
      (await request(app).delete(`/auth/keys/${second.id}`).set('authorization', `Bearer ${main.token}`)).status,
    ).toBe(204);
  });

  it('lists which key is the main one', async () => {
    const main = await createKey(app, 'main', 'admin');
    await createKey(app, 'other', 'admin', main.token);
    const res = await request(app).get('/auth/keys').set('authorization', `Bearer ${main.token}`);
    const flags = Object.fromEntries(res.body.keys.map((k: { name: string; primary: boolean }) => [k.name, k.primary]));
    expect(flags).toEqual({ main: true, other: false });
  });

  it('rotates a key: new value works, old one stops, id and name stay', async () => {
    const main = await createKey(app, 'main', 'admin');
    const res = await request(app)
      .post(`/auth/keys/${main.id}/rotate`)
      .set('authorization', `Bearer ${main.token}`);
    expect(res.status).toBe(200);
    expect(res.body.token).not.toBe(main.token);
    expect(res.body.key).toMatchObject({ id: main.id, name: 'main', scope: 'admin' });
    expect((await request(app).get('/sessions').set('authorization', `Bearer ${main.token}`)).status).toBe(401);
    expect((await request(app).get('/sessions').set('authorization', `Bearer ${res.body.token}`)).status).toBe(200);
  });

  it('moves the browser cookie to the new value when it rotates its own key', async () => {
    const main = await createKey(app, 'main', 'admin');
    const res = await request(app)
      .post(`/auth/keys/${main.id}/rotate`)
      .set('cookie', `${AUTH_COOKIE}=${main.token}`);
    expect(res.status).toBe(200);
    expect(String(res.headers['set-cookie'])).toContain(`${AUTH_COOKIE}=${res.body.token}`);
  });

  it('will not let a webhook key rotate anything', async () => {
    const main = await createKey(app, 'main', 'admin');
    const ci = await createKey(app, 'ci', 'webhook', main.token);
    const res = await request(app).post(`/auth/keys/${main.id}/rotate`).set('authorization', `Bearer ${ci.token}`);
    expect(res.status).toBe(403);
  });

  it('marks which key the caller is using, and never returns hashes', async () => {
    const admin = await createKey(app, 'laptop', 'admin');
    const res = await request(app).get('/auth/keys').set('authorization', `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    expect(res.body.currentKeyId).toBe(admin.id);
    expect(JSON.stringify(res.body)).not.toContain('hash');
    expect(JSON.stringify(res.body)).not.toContain(admin.token);
  });

  it('rejects an unknown scope rather than defaulting to admin', async () => {
    const res = await request(app).post('/auth/keys').send({ name: 'x', scope: 'superuser' });
    expect(res.status).toBe(400);
    // A silently-widened scope is the worst possible failure for this feature.
    expect(resolveAuthPolicy(undefined, dataDir).required).toBe(false);
  });

  it('refuses key management entirely when the deployment owns the token', async () => {
    const envApp = buildServer({ dataDir, authToken: 'from-the-env', adapters: freshAdapters() });
    const auth = { authorization: 'Bearer from-the-env' };
    expect((await request(envApp).get('/auth/keys').set(auth)).status).toBe(409);
    expect((await request(envApp).post('/auth/keys').set(auth).send({ name: 'x', scope: 'admin' })).status).toBe(409);
    expect((await request(envApp).delete('/auth/keys/abcd').set(auth)).status).toBe(409);
    expect((await request(envApp).get('/auth/status')).body).toMatchObject({
      required: true,
      source: 'env',
      canManageKeys: false,
    });
  });

  it('survives a restart — keys are on disk, not in memory', async () => {
    const { token } = await createKey(app, 'laptop', 'admin');
    const restarted = buildServer({ dataDir, adapters: freshAdapters() });
    expect((await request(restarted).get('/sessions').set('authorization', `Bearer ${token}`)).status).toBe(200);
  });

  it('logs in through the form with any valid key', async () => {
    const { token } = await createKey(app, 'laptop', 'admin');
    const login = await request(app).post('/login').type('form').send({ token });
    expect(login.status).toBe(302);
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    expect((await request(app).get('/sessions').set('cookie', cookie)).status).toBe(200);
  });

  it('does not downgrade an admin session when it creates a narrow key', async () => {
    // Creating a webhook key must not overwrite the admin's own cookie with it.
    const admin = await createKey(app, 'laptop', 'admin');
    const res = await request(app)
      .post('/auth/keys')
      .set('authorization', `Bearer ${admin.token}`)
      .send({ name: 'ci', scope: 'webhook' });
    expect(res.status).toBe(201);
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});

describe('webhook-scoped keys are confined', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;
  let adminToken: string;
  let ciToken: string;

  beforeEach(async () => {
    dataDir = tmpDir();
    app = buildServer({ dataDir, adapters: freshAdapters() });
    adminToken = (await createKey(app, 'laptop', 'admin')).token;
    ciToken = (await createKey(app, 'github-actions', 'webhook', adminToken)).token;
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it('is refused on everything except posting an event', async () => {
    const auth = { authorization: `Bearer ${ciToken}` };
    for (const call of [
      request(app).get('/sessions').set(auth),
      request(app).post('/sessions').set(auth).send({ agentType: 'claude', workDir: dataDir }),
      request(app).delete('/sessions/sess_x').set(auth),
      request(app).get('/fs/browse').set(auth),
      request(app).get('/auth/keys').set(auth),
    ]) {
      const res = await call;
      // 403, not 401: the key is valid, just narrow. Telling a CI operator
      // "unauthorized" would send them hunting for a bad token.
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/scoped/i);
    }
  });

  it('can still post its event', async () => {
    // 404 (no such session) means it got past the gate, which is the point.
    const res = await request(app)
      .post('/webhooks/sess_missing')
      .set('authorization', `Bearer ${ciToken}`)
      .send({ content: 'build failed' });
    expect(res.status).toBe(404);
  });
});

/**
 * THE REGRESSION THAT MATTERS.
 *
 * Express middleware never runs for a WebSocket upgrade. A scope enforced only
 * in the middleware would leave a webhook-scoped CI key — handed out precisely
 * because it should only be able to post events — able to open an interactive
 * shell into an agent with Bash and Edit. Same two-call-sites trap as the
 * original auth work, two refactors later.
 */
describe('scope is enforced on the WebSocket upgrade', () => {
  let dataDir: string;
  let server: http.Server;
  let port: number;
  let app: ReturnType<typeof buildServer>;
  let adminToken: string;
  let ciToken: string;

  beforeEach(async () => {
    dataDir = tmpDir();
    app = buildServer({ dataDir, adapters: freshAdapters() });
    adminToken = (await createKey(app, 'laptop', 'admin')).token;
    ciToken = (await createKey(app, 'github-actions', 'webhook', adminToken)).token;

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

  it('refuses a webhook-scoped key with 403, not a shell', async () => {
    await expect(upgradeStatus({ authorization: `Bearer ${ciToken}` })).resolves.toBe(403);
  });

  it('refuses it by cookie too, which is how a browser would present it', async () => {
    await expect(upgradeStatus({ cookie: `${AUTH_COOKIE}=${ciToken}` })).resolves.toBe(403);
  });

  it('still admits an admin key', async () => {
    // 404 means auth and scope both passed, and it reached the session lookup.
    await expect(upgradeStatus({ authorization: `Bearer ${adminToken}` })).resolves.toBe(404);
  });

  it('refuses a revoked key immediately, with no restart', async () => {
    const doomed = await createKey(app, 'old-laptop', 'admin', adminToken);
    await expect(upgradeStatus({ authorization: `Bearer ${doomed.token}` })).resolves.toBe(404);

    await request(app).delete(`/auth/keys/${doomed.id}`).set('authorization', `Bearer ${adminToken}`);

    await expect(upgradeStatus({ authorization: `Bearer ${doomed.token}` })).resolves.toBe(401);
    await expect(upgradeStatus({ authorization: `Bearer ${adminToken}` })).resolves.toBe(404);
  });
});
