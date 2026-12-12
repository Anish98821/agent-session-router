import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildServer } from '../../src/server.js';
import { arrivedViaProxy, isLocalRequest } from '../../src/lib/net.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';

/**
 * `cloudflared` connects to the router FROM LOCALHOST, so every request that
 * arrives through a tunnel has `socket.remoteAddress === '127.0.0.1'` —
 * including one from the other side of the world.
 *
 * Two guards were written on the assumption that a loopback socket proves the
 * operator is at the keyboard, and a tunnel silently defeats both. Chained,
 * they took a router from "secured" to "one unauthenticated POST from anywhere
 * away from an admin key", which on this API is a shell.
 */

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'asr-tunnel-'));
}

function freshAdapters() {
  return { claude: new MockAdapter(), codex: new CodexAdapter() };
}

describe('proxy detection', () => {
  const local = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };

  it('treats any proxy header as proof the request is not local', () => {
    expect(isLocalRequest(local)).toBe(true);
    for (const header of [
      'cf-connecting-ip',
      'cf-ray',
      'x-forwarded-for',
      'x-forwarded-proto',
      'x-forwarded-host',
      'x-real-ip',
      'forwarded',
    ]) {
      const req = { headers: { [header]: 'anything' }, socket: { remoteAddress: '127.0.0.1' } };
      expect(arrivedViaProxy(req), header).toBe(true);
      // The socket still says loopback. That is exactly the trap.
      expect(isLocalRequest(req), header).toBe(false);
    }
  });

  it('is not fooled by a non-loopback socket either', () => {
    expect(isLocalRequest({ headers: {}, socket: { remoteAddress: '203.0.113.9' } })).toBe(false);
  });
});

describe('bootstrap behind a tunnel', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    dataDir = tmpDir();
    app = buildServer({ dataDir, adapters: freshAdapters() });
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it('still lets a genuinely local caller mint the first key', async () => {
    const res = await request(app).post('/auth/keys').send({ name: 'laptop', scope: 'admin' });
    expect(res.status).toBe(201);
  });

  it('refuses a tunneled caller, despite the loopback socket', async () => {
    const res = await request(app)
      .post('/auth/keys')
      .set('cf-connecting-ip', '203.0.113.9')
      .send({ name: 'attacker', scope: 'admin' });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/proxy or tunnel/i);
  });

  /**
   * The asymmetry that makes this sound: these headers are client-settable, so
   * trusting them to DENY can only ever cause a refusal. Trusting them to ALLOW
   * would be the bug — which is why `sourceKey()` refuses to key rate limits on
   * X-Forwarded-For. The two rules are opposites on purpose.
   */
  it('a forged header can only ever cost the caller access, never grant it', async () => {
    const res = await request(app)
      .post('/auth/keys')
      .set('x-forwarded-for', '127.0.0.1')
      .send({ name: 'attacker', scope: 'admin' });
    expect(res.status).toBe(403);
  });

  it('stays refused from loopback once ANY request has come through a proxy', async () => {
    // The sticky half. A header check only sees the request in front of it, and
    // the operator's own browser IS local even while a tunnel publishes the
    // same port to the world.
    await request(app).get('/health').set('cf-connecting-ip', '203.0.113.9');

    const res = await request(app).post('/auth/keys').send({ name: 'laptop', scope: 'admin' });
    expect(res.status).toBe(403);
  });

  it('does not leak the exposed flag between server instances', async () => {
    // It lives in the buildAuthGate closure, not at module level.
    await request(app).get('/health').set('cf-connecting-ip', '203.0.113.9');
    const other = buildServer({ dataDir: tmpDir(), adapters: freshAdapters() });
    expect((await request(other).post('/auth/keys').send({ name: 'x', scope: 'admin' })).status).toBe(201);
  });
});

describe('authentication cannot be turned off', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;
  let adminToken: string;

  beforeEach(async () => {
    dataDir = tmpDir();
    app = buildServer({ dataDir, adapters: freshAdapters() });
    adminToken = (await request(app).post('/auth/keys').send({ name: 'laptop', scope: 'admin' })).body
      .token;
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it('has no route that turns it off', async () => {
    const res = await request(app).delete('/auth/token').set('authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(404);
    // And the key still works, i.e. nothing was cleared.
    expect((await request(app).get('/sessions').set('authorization', `Bearer ${adminToken}`)).status).toBe(200);
    expect((await request(app).get('/sessions')).status).toBe(401);
  });
});

describe('a router with no key yet', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    dataDir = tmpDir();
    app = buildServer({ dataDir, adapters: freshAdapters() });
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  it('refuses anything that arrives through a tunnel', async () => {
    const res = await request(app).get('/sessions').set('cf-connecting-ip', '203.0.113.9');
    expect(res.status).toBe(403);
  });

  it('stays refused for local requests once a tunnel has been seen', async () => {
    await request(app).get('/health').set('x-forwarded-for', '203.0.113.9');
    expect((await request(app).get('/sessions')).status).toBe(403);
  });

  it('still answers this machine, so the first key can be made', async () => {
    expect((await request(app).get('/sessions')).status).toBe(200);
  });
});
