import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildServer } from '../../src/server.js';
import { attachTerminalSocket } from '../../src/routes/terminal.js';
import { AUTH_COOKIE, AuthFailureLimiter, credentialFrom, secretsMatch } from '../../src/lib/auth.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';

const TOKEN = 'correct-horse-battery-staple';

describe('auth primitives', () => {
  it('accepts a matching secret and rejects a wrong one', () => {
    expect(secretsMatch(TOKEN, TOKEN)).toBe(true);
    expect(secretsMatch(TOKEN, 'nope')).toBe(false);
  });

  it('compares different-length secrets without throwing', () => {
    // Raw timingSafeEqual throws on unequal lengths; hashing first is what
    // makes this both constant-time and length-independent. A prefix of the
    // real token is the case that would otherwise leak its length.
    expect(() => secretsMatch(TOKEN.slice(0, 5), TOKEN)).not.toThrow();
    expect(secretsMatch(TOKEN.slice(0, 5), TOKEN)).toBe(false);
    expect(secretsMatch(`${TOKEN}x`, TOKEN)).toBe(false);
  });

  it('reads a credential from either a bearer header or the cookie', () => {
    expect(credentialFrom({ headers: { authorization: `Bearer ${TOKEN}` } })).toBe(TOKEN);
    expect(credentialFrom({ headers: { cookie: `${AUTH_COOKIE}=${TOKEN}` } })).toBe(TOKEN);
    expect(credentialFrom({ headers: { cookie: `other=x; ${AUTH_COOKIE}=${TOKEN}; y=z` } })).toBe(TOKEN);
    expect(credentialFrom({ headers: {} })).toBeUndefined();
    expect(credentialFrom({ headers: { authorization: 'Basic abc' } })).toBeUndefined();
  });

  it('blocks a source after repeated failures and reports a retry delay', () => {
    const limiter = new AuthFailureLimiter(3, 60_000);
    expect(limiter.isBlocked('1.2.3.4')).toBe(false);
    for (let i = 0; i < 3; i += 1) limiter.recordFailure('1.2.3.4');
    expect(limiter.isBlocked('1.2.3.4')).toBe(true);
    expect(limiter.retryAfterSeconds('1.2.3.4')).toBeGreaterThan(0);
    // Per-source, so one attacker cannot lock out the operator.
    expect(limiter.isBlocked('5.6.7.8')).toBe(false);
    limiter.recordSuccess('1.2.3.4');
    expect(limiter.isBlocked('1.2.3.4')).toBe(false);
  });
});

describe('HTTP auth gate', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-auth-'));
    app = buildServer({
      dataDir,
      authToken: TOKEN,
      adapters: { claude: new MockAdapter(), codex: new CodexAdapter() },
    });
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('refuses unauthenticated requests across the API surface', async () => {
    for (const call of [
      request(app).get('/sessions'),
      request(app).post('/sessions').send({ agentType: 'claude', workDir: dataDir }),
      request(app).delete('/sessions/sess_x'),
      request(app).post('/webhooks/sess_x').send({ content: 'hi' }),
      request(app).get('/fs/browse'),
    ]) {
      const res = await call;
      expect(res.status).toBe(401);
    }
  });

  it('accepts a valid bearer token', async () => {
    const res = await request(app).get('/sessions').set('authorization', `Bearer ${TOKEN}`);
    expect(res.status).toBe(200);
  });

  it('accepts a valid cookie', async () => {
    const res = await request(app).get('/sessions').set('cookie', `${AUTH_COOKIE}=${TOKEN}`);
    expect(res.status).toBe(200);
  });

  it('rejects a wrong token and a prefix of the real one', async () => {
    for (const bad of ['wrong', TOKEN.slice(0, -1), `${TOKEN}extra`]) {
      const res = await request(app).get('/sessions').set('authorization', `Bearer ${bad}`);
      expect(res.status, bad).toBe(401);
    }
  });

  it('leaves /health reachable without a credential', async () => {
    // So a tunnel or uptime probe does not need the secret.
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('serves a login form to an unauthenticated browser, not JSON', async () => {
    const res = await request(app).get('/sessions').set('accept', 'text/html');
    expect(res.status).toBe(401);
    expect(res.text).toContain('<form');
  });

  it('sets an httpOnly, SameSite=Lax cookie on successful login', async () => {
    const res = await request(app).post('/login').type('form').send({ token: TOKEN });
    expect(res.status).toBe(302);
    // The marker is how the web UI knows to offer a PIN after a fresh sign-in.
    expect(res.headers.location).toBe('/?signedIn=1');
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toContain(`${AUTH_COOKIE}=`);
    expect(cookie).toMatch(/HttpOnly/i);
    // Lax is what stops any web page driving this router cross-origin with
    // the operator's cookie.
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('rejects a bad login without setting a cookie', async () => {
    const res = await request(app).post('/login').type('form').send({ token: 'nope' });
    expect(res.status).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('rate-limits repeated failures with a Retry-After', async () => {
    let last = await request(app).get('/sessions');
    for (let i = 0; i < 15; i += 1) {
      last = await request(app).get('/sessions').set('authorization', 'Bearer wrong');
    }
    expect(last.status).toBe(429);
    expect(last.headers['retry-after']).toBeDefined();
  });

  it('is off entirely when no token is configured', async () => {
    const open = buildServer({
      dataDir,
      adapters: { claude: new MockAdapter(), codex: new CodexAdapter() },
    });
    expect((await request(open).get('/sessions')).status).toBe(200);
  });
});

describe('channel reply route', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-auth-ch-'));
    app = buildServer({
      dataDir,
      authToken: TOKEN,
      adapters: { claude: new MockAdapter(), codex: new CodexAdapter() },
    });
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  /**
   * The trap this pins: the channel subprocess is spawned by Claude Code and
   * can only be configured through env in its .mcp.json, so it cannot hold the
   * operator token. If /internal were gated on the operator token, enabling
   * auth would 401 every reply — and the failure would surface only inside the
   * agent's own tool result, i.e. silently.
   */
  it('does not answer the operator token, and never falls through to the gate', async () => {
    const res = await request(app)
      .post('/internal/adapters/claude/sess_x/reply')
      .set('authorization', `Bearer ${TOKEN}`)
      .send({ text: 'hi' });
    // 401 from the channel-token check, not from the operator gate — the point
    // is that it is checked at all rather than being an open path.
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/channel token/i);
  });

  it('refuses a reply with no credential', async () => {
    const res = await request(app).post('/internal/adapters/claude/sess_x/reply').send({ text: 'hi' });
    expect(res.status).toBe(401);
  });
});

/**
 * THE REGRESSION THAT MATTERS.
 *
 * routes/terminal.ts binds the raw http.Server 'upgrade' event, which Express
 * middleware never runs for. Auth added only as app.use() would return 401 on
 * every REST route above while leaving this socket — an interactive shell into
 * an agent with Bash and Edit — completely open, and the app would look
 * secured.
 */
describe('WebSocket upgrade auth', () => {
  let dataDir: string;
  let server: http.Server;
  let port: number;

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-auth-ws-'));
    const app = buildServer({
      dataDir,
      authToken: TOKEN,
      adapters: { claude: new MockAdapter(), codex: new CodexAdapter() },
    });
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

  it('refuses an unauthenticated upgrade with 401', async () => {
    await expect(upgradeStatus()).resolves.toBe(401);
  });

  it('refuses an upgrade presenting a wrong token', async () => {
    await expect(upgradeStatus({ authorization: 'Bearer wrong' })).resolves.toBe(401);
  });

  it('authenticates the upgrade by cookie, which is all a browser can send', async () => {
    // The browser WebSocket API cannot set headers, so if the cookie were not
    // accepted here the terminal could not authenticate at all.
    // 404 (not 401) means auth passed and it got as far as the session lookup.
    await expect(upgradeStatus({ cookie: `${AUTH_COOKIE}=${TOKEN}` })).resolves.toBe(404);
  });

  it('authenticates the upgrade by bearer token', async () => {
    await expect(upgradeStatus({ authorization: `Bearer ${TOKEN}` })).resolves.toBe(404);
  });
});
