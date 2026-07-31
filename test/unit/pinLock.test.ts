import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildServer } from '../../src/server.js';
import { attachTerminalSocket } from '../../src/routes/terminal.js';
import { AUTH_COOKIE, PIN_COOKIE } from '../../src/lib/auth.js';
import { IDLE_MS, PinLock } from '../../src/lib/pinLock.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';

const PIN = '135790';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'asr-pin-'));
}

function freshAdapters() {
  return { claude: new MockAdapter(), codex: new CodexAdapter() };
}

/** Pulls one cookie's value out of a Set-Cookie header list. */
function cookieValue(res: request.Response, name: string): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const hit = (raw ?? []).find((c) => c.startsWith(`${name}=`));
  return hit?.split(';')[0].slice(name.length + 1);
}

describe('PinLock primitives', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = tmpDir();
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it('never stores the PIN, and does not store a bare sha256 of it', () => {
    const lock = new PinLock(dataDir);
    lock.set(PIN);
    const raw = fs.readFileSync(path.join(dataDir, 'pin.json'), 'utf-8');
    expect(raw).not.toContain(PIN);
    const parsed = JSON.parse(raw) as { salt: string; hash: string };
    // A 10^6 search space against a bare sha256 is exhausted offline in
    // microseconds, which is exactly why this one is scrypt with a per-PIN
    // salt. Assert it is NOT the sha256 an unthinking port would produce.
    expect(parsed.hash).not.toBe(crypto.createHash('sha256').update(PIN).digest('hex'));
    expect(parsed.salt).toHaveLength(32);
    expect(parsed.hash).toHaveLength(128);
  });

  it('rejects anything that is not exactly 6 digits', () => {
    const lock = new PinLock(dataDir);
    for (const bad of ['12345', '1234567', 'abcdef', '12 456', '']) {
      expect(() => lock.set(bad), bad).toThrow(/6 digits/);
    }
  });

  it('round-trips an unlock cookie and refuses a forged one', () => {
    const lock = new PinLock(dataDir);
    lock.set(PIN);
    const cookie = lock.unlock(PIN);
    expect(cookie).toBeTruthy();
    expect(lock.check(cookie).unlocked).toBe(true);
    expect(lock.unlock('000000')).toBeUndefined();

    // Tampering with either half must fail, and must not throw on a
    // wrong-length mac (timingSafeEqual does, and the value is attacker-controlled).
    const [payload, mac] = cookie!.split('.');
    expect(lock.check(`${payload}.${mac}x`).unlocked).toBe(false);
    expect(lock.check(`${payload}.short`).unlocked).toBe(false);
    expect(lock.check('garbage').unlocked).toBe(false);
    expect(lock.check(undefined).unlocked).toBe(false);
  });

  it('expires on idle and refreshes while active', () => {
    const lock = new PinLock(dataDir);
    lock.set(PIN);
    const cookie = lock.unlock(PIN)!;
    const now = Date.now();

    expect(lock.check(cookie, now + 60_000).unlocked).toBe(true);
    // Not refreshed while it is still fresh — otherwise every response carries
    // a Set-Cookie.
    expect(lock.check(cookie, now + 60_000).refresh).toBeUndefined();
    // Refreshed once it has some age: this is what makes the window rolling.
    expect(lock.check(cookie, now + 6 * 60_000).refresh).toBeTruthy();

    expect(lock.check(cookie, now + IDLE_MS + 1000).unlocked).toBe(false);
  });

  it('invalidates existing unlocks when the PIN changes', () => {
    const lock = new PinLock(dataDir);
    lock.set(PIN);
    const before = lock.unlock(PIN)!;
    expect(lock.check(before).unlocked).toBe(true);

    lock.set('246801');
    // A compromised session must not survive the response to it.
    expect(lock.check(before).unlocked).toBe(false);
  });

  it('survives a restart — the unlock is signed, not stored per session', () => {
    const first = new PinLock(dataDir);
    first.set(PIN);
    const cookie = first.unlock(PIN)!;

    const restarted = new PinLock(dataDir);
    expect(restarted.check(cookie).unlocked).toBe(true);
  });

  it('locks out after repeated wrong PINs, and an admin can clear it', () => {
    const lock = new PinLock(dataDir);
    lock.set(PIN);
    for (let i = 0; i < 5; i += 1) lock.unlock('000000');
    expect(lock.lockedOut).toBe(true);
    // Even the RIGHT pin is refused while locked out — that is the point.
    expect(lock.unlock(PIN)).toBeUndefined();

    // The recovery path that makes a global (not per-IP) counter affordable.
    lock.clearLockout();
    expect(lock.lockedOut).toBe(false);
    expect(lock.unlock(PIN)).toBeTruthy();
  });

  it('is simply absent when no PIN is set', () => {
    const lock = new PinLock(dataDir);
    expect(lock.required).toBe(false);
    // Nothing configured means nothing to lock, not "locked forever".
    expect(lock.check(undefined).unlocked).toBe(true);
  });
});

describe('PIN over the HTTP gate', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;
  let adminToken: string;

  beforeEach(async () => {
    dataDir = tmpDir();
    app = buildServer({ dataDir, adapters: freshAdapters() });
    const created = await request(app).post('/auth/keys').send({ name: 'laptop', scope: 'admin' });
    adminToken = created.body.token;
    await request(app)
      .post('/auth/pin')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ pin: PIN });
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  /**
   * THE REGRESSION THAT MATTERS.
   *
   * The PIN is a browser lock. If it applied to bearer credentials too, then
   * switching it on would 423 every CI and monitoring sender pointed at this
   * router — a silent outage of the thing the router exists to do.
   */
  it('does not apply to bearer credentials — CI keeps working', async () => {
    const res = await request(app).get('/sessions').set('authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);

    const webhookKey = (
      await request(app)
        .post('/auth/keys')
        .set('authorization', `Bearer ${adminToken}`)
        .send({ name: 'ci', scope: 'webhook' })
    ).body.token;

    // 404 = past the gate, i.e. no such session. Not 423.
    const hook = await request(app)
      .post('/webhooks/sess_missing')
      .set('authorization', `Bearer ${webhookKey}`)
      .send({ content: 'build failed' });
    expect(hook.status).toBe(404);
  });

  it('423s a cookie-authenticated browser until it unlocks', async () => {
    const locked = await request(app).get('/sessions').set('cookie', `${AUTH_COOKIE}=${adminToken}`);
    expect(locked.status).toBe(423);
    expect(locked.body.pin).toBe(true);

    const unlock = await request(app)
      .post('/auth/pin/unlock')
      .set('cookie', `${AUTH_COOKIE}=${adminToken}`)
      .send({ pin: PIN });
    expect(unlock.status).toBe(200);
    const pinCookie = cookieValue(unlock, PIN_COOKIE);
    expect(pinCookie).toBeTruthy();

    const ok = await request(app)
      .get('/sessions')
      .set('cookie', `${AUTH_COOKIE}=${adminToken}; ${PIN_COOKIE}=${pinCookie}`);
    expect(ok.status).toBe(200);
  });

  it('lets a locked browser reach status and the unlock route, nothing else', async () => {
    const cookie = `${AUTH_COOKIE}=${adminToken}`;
    expect((await request(app).get('/auth/status').set('cookie', cookie)).status).toBe(200);
    expect((await request(app).get('/auth/keys').set('cookie', cookie)).status).toBe(423);
    expect((await request(app).get('/fs/browse').set('cookie', cookie)).status).toBe(423);
  });

  it('serves the app to a locked browser navigating, so it can render the lock screen', async () => {
    // The visitor is authenticated; there is nothing to withhold, and the SPA
    // renders the overlay off the 423 its first API call receives.
    const res = await request(app)
      .get('/settings')
      .set('accept', 'text/html')
      .set('cookie', `${AUTH_COOKIE}=${adminToken}`);
    expect(res.status).not.toBe(423);
    expect(res.status).toBeLessThan(400);
  });

  /**
   * A locked browser doing a fresh page load gets index.html through (it is an
   * HTML GET), but the <script> request it then makes carries `Accept` without
   * text/html and was answered 423 — so the bundle never loaded and the page
   * rendered blank, with no lock screen and no error. Observed live.
   */
  it('serves the app bundle to a locked browser, or the page renders blank', async () => {
    const res = await request(app)
      .get('/assets/index-abc123.js')
      .set('accept', '*/*')
      .set('cookie', `${AUTH_COOKIE}=${adminToken}`);
    // 404 in the test env (no built assets) is fine — the point is that it is
    // NOT 423, i.e. the lock did not refuse it.
    expect(res.status).not.toBe(423);
  });

  it('reports lock state on the public status route', async () => {
    const res = await request(app).get('/auth/status');
    expect(res.body.pinRequired).toBe(true);
    expect(res.body.pinUnlocked).toBe(false);
  });

  it('rejects a wrong PIN, then rate-limits with Retry-After', async () => {
    for (let i = 0; i < 5; i += 1) {
      const bad = await request(app)
        .post('/auth/pin/unlock')
        .set('cookie', `${AUTH_COOKIE}=${adminToken}`)
        .send({ pin: '000000' });
      expect(bad.status).toBe(401);
    }
    const limited = await request(app)
      .post('/auth/pin/unlock')
      .set('cookie', `${AUTH_COOKIE}=${adminToken}`)
      .send({ pin: PIN });
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();

    // An admin bearer key clears the lockout — the recovery path that makes a
    // global counter safe.
    await request(app).get('/sessions').set('authorization', `Bearer ${adminToken}`);
    const after = await request(app)
      .post('/auth/pin/unlock')
      .set('cookie', `${AUTH_COOKIE}=${adminToken}`)
      .send({ pin: PIN });
    expect(after.status).toBe(200);
  });

  it('refuses a PIN that is not 6 digits, and can be removed', async () => {
    const bad = await request(app)
      .post('/auth/pin')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ pin: '123' });
    expect(bad.status).toBe(400);

    const removed = await request(app)
      .delete('/auth/pin')
      .set('authorization', `Bearer ${adminToken}`);
    expect(removed.status).toBe(204);
    expect((await request(app).get('/sessions').set('cookie', `${AUTH_COOKIE}=${adminToken}`)).status).toBe(200);
  });

  it('applies to a browser even when no keys are configured', async () => {
    // A PIN with key auth off is a legitimate loopback setup; the lock must
    // still hold or the feature does nothing in that configuration.
    const bare = tmpDir();
    try {
      const lock = new PinLock(bare);
      lock.set(PIN);
      const open = buildServer({ dataDir: bare, adapters: freshAdapters(), pinLock: lock });
      expect((await request(open).get('/sessions')).status).toBe(423);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });
});

/**
 * Same two-call-sites rule as everything else in this gate: Express middleware
 * never runs for an upgrade, so the terminal — the most sensitive surface here
 * — needs the PIN checked explicitly or it stays open while the UI is locked.
 */
describe('PIN over the WebSocket upgrade', () => {
  let dataDir: string;
  let server: http.Server;
  let port: number;
  let app: ReturnType<typeof buildServer>;
  let adminToken: string;
  let pinCookie: string;

  beforeEach(async () => {
    dataDir = tmpDir();
    app = buildServer({ dataDir, adapters: freshAdapters() });
    adminToken = (await request(app).post('/auth/keys').send({ name: 'laptop', scope: 'admin' })).body
      .token;
    const set = await request(app)
      .post('/auth/pin')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ pin: PIN });
    pinCookie = cookieValue(set, PIN_COOKIE)!;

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

  it('refuses a locked browser with 423, not a shell', async () => {
    await expect(upgradeStatus({ cookie: `${AUTH_COOKIE}=${adminToken}` })).resolves.toBe(423);
  });

  it('admits the same browser once unlocked', async () => {
    // 404 = auth, scope and PIN all passed, and it reached the session lookup.
    await expect(
      upgradeStatus({ cookie: `${AUTH_COOKIE}=${adminToken}; ${PIN_COOKIE}=${pinCookie}` }),
    ).resolves.toBe(404);
  });

  it('does not lock out a bearer-token client', async () => {
    await expect(upgradeStatus({ authorization: `Bearer ${adminToken}` })).resolves.toBe(404);
  });
});
