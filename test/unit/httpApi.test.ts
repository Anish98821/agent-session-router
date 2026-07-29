import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildServer } from '../../src/server.js';
import { config } from '../../src/config.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';

describe('HTTP API', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;
  const originalAllowPrivate = config.allowPrivateCallbacks;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-http-'));
    const mock = new MockAdapter();
    app = buildServer({ dataDir, allowedRoots: [dataDir], rateLimit: false, adapters: { claude: mock, codex: new CodexAdapter() } });
    // The callback_url test posts to a real echo server on loopback, which the
    // SSRF policy blocks by default. The policy itself is covered in
    // safeFetch.test.ts; here it would only get in the way.
    config.allowPrivateCallbacks = true;
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    config.allowPrivateCallbacks = originalAllowPrivate;
  });

  it('GET /health returns ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('POST /sessions validates the body', async () => {
    const res = await request(app).post('/sessions').send({ agentType: 'bogus', workDir: dataDir });
    expect(res.status).toBe(400);
  });

  it('creates a claude session (mock adapter) and lists it', async () => {
    const created = await request(app).post('/sessions').send({ agentType: 'claude', workDir: dataDir });
    expect(created.status).toBe(201);
    // Creation is async: 201 comes back before the agent has spawned.
    expect(created.body.status).toBe('starting');

    const listed = await request(app).get('/sessions');
    expect(listed.body).toHaveLength(1);

    // ...and the record reaches `running` on its own, observable by polling.
    let status = created.body.status;
    for (let i = 0; i < 50 && status !== 'running'; i++) {
      await new Promise((r) => setTimeout(r, 10));
      status = (await request(app).get(`/sessions/${created.body.id}`)).body.status;
    }
    expect(status).toBe('running');
  });

  it('returns 501 for codex session creation (stub adapter)', async () => {
    const res = await request(app).post('/sessions').send({ agentType: 'codex', workDir: dataDir });
    expect(res.status).toBe(501);
  });

  it('returns 404 for a webhook to an unknown session', async () => {
    const res = await request(app).post('/webhooks/does-not-exist').send({ content: 'hi' });
    expect(res.status).toBe(404);
  });

  it('delivers a webhook, records it, and routes the reply to callback_url', async () => {
    const created = await request(app).post('/sessions').send({ agentType: 'claude', workDir: dataDir });
    const sessionId = created.body.id;

    // Small local echo server to receive the callback POST.
    const received: unknown[] = [];
    const echoServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push(JSON.parse(body));
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => echoServer.listen(0, '127.0.0.1', resolve));
    const address = echoServer.address();
    const echoPort = typeof address === 'object' && address ? address.port : 0;

    const webhookRes = await request(app)
      .post(`/webhooks/${sessionId}`)
      .send({ content: 'build failed', callback_url: `http://127.0.0.1:${echoPort}/` });
    expect(webhookRes.status).toBe(202);

    // Reply is fired synchronously-ish by MockAdapter; give the callback POST a tick.
    await new Promise((r) => setTimeout(r, 100));
    expect(received).toHaveLength(1);
    expect((received[0] as { text: string }).text).toBe('echo: build failed');

    await new Promise<void>((resolve) => echoServer.close(() => resolve()));
  });

  it('strips non-identifier-safe meta keys instead of failing the request', async () => {
    const created = await request(app).post('/sessions').send({ agentType: 'claude', workDir: dataDir });
    const sessionId = created.body.id;

    const res = await request(app)
      .post(`/webhooks/${sessionId}`)
      .send({ content: 'hi', meta: { valid_key: 'ok', 'bad-key': 'stripped' } });
    expect(res.status).toBe(202);

    const events = await request(app).get(`/sessions/${sessionId}/events`);
    expect(events.body.events[0].meta).toEqual({ valid_key: 'ok' });
  });

  it('stores events for retrieval via status endpoint when no callback_url is given', async () => {
    const created = await request(app).post('/sessions').send({ agentType: 'claude', workDir: dataDir });
    const sessionId = created.body.id;

    await request(app).post(`/webhooks/${sessionId}`).send({ content: 'no callback here' });
    const events = await request(app).get(`/sessions/${sessionId}/events`);
    expect(events.body.events).toHaveLength(1);
    expect(events.body.replies).toHaveLength(1);
  });

  it('DELETE removes the session', async () => {
    const created = await request(app).post('/sessions').send({ agentType: 'claude', workDir: dataDir });
    const del = await request(app).delete(`/sessions/${created.body.id}`);
    expect(del.status).toBe(204);
    const get = await request(app).get(`/sessions/${created.body.id}`);
    expect(get.status).toBe(404);
  });
});
