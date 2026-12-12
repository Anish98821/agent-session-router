import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildServer } from '../../src/server.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { injectAuthorized } from '../../src/adapters/claude/injectAuth.js';
import { MAX_HOPS, PAIR_LIMIT, type ClusterService } from '../../src/clusters/ClusterService.js';
import type { SessionRegistry } from '../../src/registry/SessionRegistry.js';
import type { EventStore } from '../../src/delivery/eventStore.js';
import { MockAdapter } from './mockAdapter.js';

/** The mock plus the one ClaudeAdapter method the internal routes need, so the
 * channel-token gate can be exercised without spawning anything. */
/** Deliveries that were session-to-session messages, leaving out the router's
 * own join/leave notices. */
const sessionMessages = (mock: MockAdapter) => mock.delivered.filter((e) => e.meta?.source === 'session');
const notices = (mock: MockAdapter, sessionId: string) =>
  mock.delivered.filter((e) => e.sessionId === sessionId && e.meta?.source === 'router');

class ChannelMockAdapter extends MockAdapter {
  verifyChannelToken(sessionId: string, presented: string | undefined): boolean {
    return presented === `token-${sessionId}`;
  }
}

describe('clusters', () => {
  let dataDir: string;
  let mock: ChannelMockAdapter;
  let app: ReturnType<typeof buildServer>;
  let registry: SessionRegistry;
  let clusters: ClusterService;

  function boot() {
    app = buildServer({
      dataDir,
      allowedRoots: [dataDir],
      rateLimit: false,
      clusters: true,
      adapters: { claude: mock, codex: new CodexAdapter() },
    });
    registry = app.locals.registry;
    clusters = app.locals.clusters;
  }

  async function runningSession(name?: string) {
    const record = registry.create({ agentType: 'claude', workDir: dataDir, name });
    await registry.whenSettled(record.id);
    expect(registry.get(record.id).status).toBe('running');
    return record.id;
  }

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-clusters-'));
    mock = new ChannelMockAdapter();
    boot();
  });

  afterEach(() => {
    registry.flush();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  describe('operator API', () => {
    it('creates, lists, renames and deletes a cluster', async () => {
      const created = await request(app).post('/clusters').send({ name: 'payments incident' });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ name: 'payments incident', memberIds: [] });
      expect(created.body.id).toMatch(/^clu_/);

      const renamed = await request(app).patch(`/clusters/${created.body.id}`).send({ name: 'payments' });
      expect(renamed.body.name).toBe('payments');

      expect((await request(app).get('/clusters')).body).toHaveLength(1);
      expect((await request(app).delete(`/clusters/${created.body.id}`)).status).toBe(204);
      expect((await request(app).get('/clusters')).body).toHaveLength(0);
    });

    it('refuses an empty, duplicate or control-character name', async () => {
      expect((await request(app).post('/clusters').send({ name: '  ' })).status).toBe(400);
      await request(app).post('/clusters').send({ name: 'Alpha' });
      expect((await request(app).post('/clusters').send({ name: 'alpha' })).status).toBe(400);
      expect((await request(app).post('/clusters').send({ name: 'a‮b' })).status).toBe(400);
    });

    it('assigns and removes members, and deleting a cluster releases them', async () => {
      const a = await runningSession('a');
      const { body: cluster } = await request(app).post('/clusters').send({ name: 'team' });

      const assigned = await request(app).put(`/sessions/${a}/cluster`).send({ clusterId: cluster.id });
      expect(assigned.status).toBe(200);
      expect(assigned.body.clusterId).toBe(cluster.id);
      expect((await request(app).get('/clusters')).body[0].memberIds).toEqual([a]);

      await request(app).delete(`/clusters/${cluster.id}`);
      expect(registry.get(a).clusterId).toBeUndefined();
    });

    it('404s an unknown cluster and 400s a body without clusterId', async () => {
      const a = await runningSession();
      expect((await request(app).put(`/sessions/${a}/cluster`).send({ clusterId: 'clu_nope' })).status).toBe(404);
      expect((await request(app).put(`/sessions/${a}/cluster`).send({})).status).toBe(400);
      expect((await request(app).put(`/sessions/${a}/cluster`).send({ clusterId: null })).status).toBe(200);
    });

    it('persists clusters and membership across a restart, dropping dangling ids', async () => {
      const a = await runningSession();
      const b = await runningSession();
      const kept = clusters.create('kept');
      const gone = clusters.create('gone');
      clusters.assign(a, kept.id);
      clusters.assign(b, gone.id);
      registry.flush();

      // Simulate a cluster that vanished from clusters.json but is still named
      // on a session record.
      const file = path.join(dataDir, 'clusters.json');
      const saved = JSON.parse(fs.readFileSync(file, 'utf-8')) as { id: string }[];
      fs.writeFileSync(file, JSON.stringify(saved.filter((c) => c.id !== gone.id)));

      boot();
      expect(clusters.list().map((c) => c.name)).toEqual(['kept']);
      expect(registry.get(a).clusterId).toBe(kept.id);
      expect(registry.get(b).clusterId).toBeUndefined();
    });
  });

  describe('messaging', () => {
    it('refuses a session that is not in a cluster', async () => {
      const a = await runningSession('a');
      const b = await runningSession('b');
      await expect(clusters.send(a, b, 'hi')).rejects.toThrow(/not in a cluster/);
    });

    it('is bounded by the cluster: a session in another cluster is unreachable', async () => {
      const a = await runningSession('a');
      const b = await runningSession('b');
      clusters.assign(a, clusters.create('one').id);
      clusters.assign(b, clusters.create('two').id);
      await expect(clusters.send(a, b, 'hi')).rejects.toThrow(/No session/);
      expect(sessionMessages(mock)).toHaveLength(0);
    });

    it('delivers to a peer by name, marked as coming from a session, and logs both sides', async () => {
      mock.autoReply = false;
      const a = await runningSession('Planner');
      const b = await runningSession('Builder');
      const cluster = clusters.create('team');
      clusters.assign(a, cluster.id);
      clusters.assign(b, cluster.id);

      const sent = await clusters.send(a, 'builder', 'start on the API');
      expect(sent).toMatchObject({ from: a, to: b, hop: 1, kind: 'message' });

      const delivered = sessionMessages(mock);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]).toMatchObject({ sessionId: b, content: 'start on the API' });
      expect(delivered[0].meta).toMatchObject({
        source: 'session',
        from_session: a,
        from_name: 'Planner',
        cluster: 'team',
        hop: '1',
      });

      const events: EventStore = (clusters as unknown as { eventStore: EventStore }).eventStore;
      expect(events.get(b).events.filter((e) => e.meta?.source === 'session')).toHaveLength(1);
      expect(events.get(a).replies[0]).toMatchObject({ toSession: b, text: 'start on the API' });
      expect(clusters.messages(cluster.id)).toHaveLength(1);
    });

    it('refuses to message itself or a stopped peer', async () => {
      const a = await runningSession('a');
      const cluster = clusters.create('team');
      clusters.assign(a, cluster.id);
      await expect(clusters.send(a, a, 'hi')).rejects.toThrow(/itself/);

      // A stopped member: in the cluster, not reachable.
      const stopped = registry.create({ agentType: 'claude', workDir: dataDir, name: 'idle' });
      mock.createError = new Error('boom');
      const failing = registry.create({ agentType: 'claude', workDir: dataDir, name: 'broken' });
      await registry.whenSettled(stopped.id);
      await registry.whenSettled(failing.id);
      clusters.assign(failing.id, cluster.id);
      await expect(clusters.send(a, 'broken', 'hi')).rejects.toThrow(/not running/);
      const log = clusters.messages(cluster.id);
      expect(log.at(-1)?.blocked).toBe('not running');
    });

    it('routes a reply back to the sender and stops the chain at the hop limit', async () => {
      // The mock echoes every event as a reply, so two sessions in a cluster
      // will answer each other forever unless the router stops them — the
      // exact loop the hop limit exists for.
      const a = await runningSession('a');
      const b = await runningSession('b');
      const cluster = clusters.create('loop');
      clusters.assign(a, cluster.id);
      clusters.assign(b, cluster.id);

      await clusters.send(a, b, 'ping');
      // Let the chained, fire-and-forget reply deliveries settle.
      await new Promise((r) => setTimeout(r, 20));

      const log = clusters.messages(cluster.id);
      const delivered = log.filter((m) => !m.blocked);
      expect(delivered.map((m) => m.hop)).toEqual([1, 2, 3, 4]);
      expect(delivered.map((m) => m.to)).toEqual([b, a, b, a]);
      expect(log.at(-1)).toMatchObject({ hop: MAX_HOPS + 1, blocked: 'hop limit' });
      expect(sessionMessages(mock)).toHaveLength(MAX_HOPS);
    });

    it('only advances the hop count for a message the caller actually received', async () => {
      mock.autoReply = false;
      const a = await runningSession('a');
      const b = await runningSession('b');
      const c = await runningSession('c');
      const cluster = clusters.create('team');
      for (const id of [a, b, c]) clusters.assign(id, cluster.id);

      const toB = await clusters.send(a, b, 'question');
      // c never received toB, so naming it must not count as a reply.
      expect((await clusters.send(c, a, 'hi', toB.id)).hop).toBe(1);
      // b did receive it.
      expect((await clusters.send(b, a, 'answer', toB.id)).hop).toBe(2);
    });

    it('rate-limits a pair even when nothing is marked as a reply', async () => {
      mock.autoReply = false;
      const a = await runningSession('a');
      const b = await runningSession('b');
      const cluster = clusters.create('team');
      clusters.assign(a, cluster.id);
      clusters.assign(b, cluster.id);

      for (let i = 0; i < PAIR_LIMIT.max; i++) await clusters.send(a, b, `msg ${i}`);
      await expect(clusters.send(a, b, 'one too many')).rejects.toThrow(/Too many/);
      // The other direction has its own budget.
      await expect(clusters.send(b, a, 'fine')).resolves.toMatchObject({ hop: 1 });
    });
  });

  describe('membership notices', () => {
    it('briefs a session when it joins and tells existing members', async () => {
      mock.autoReply = false;
      const a = await runningSession('planner');
      const b = await runningSession('builder');
      const cluster = clusters.create('payments');

      clusters.assign(a, cluster.id);
      const intro = notices(mock, a);
      expect(intro).toHaveLength(1);
      expect(intro[0].meta).toMatchObject({ source: 'router', kind: 'cluster_joined', cluster: 'payments' });
      expect(intro[0].content).toMatch(/no other sessions yet/);

      clusters.assign(b, cluster.id);
      const bIntro = notices(mock, b)[0];
      // The newcomer is told who is already there and how to reach them...
      expect(bIntro.content).toContain('"planner"');
      expect(bIntro.content).toMatch(/send_to/);
      // ...and the existing member is told someone joined.
      expect(notices(mock, a).at(-1)).toMatchObject({ meta: expect.objectContaining({ kind: 'member_joined' }) });
      expect(notices(mock, a).at(-1)?.content).toContain('"builder"');
    });

    it('tells a session it was removed, and its former peers that it left', async () => {
      mock.autoReply = false;
      const a = await runningSession('a');
      const b = await runningSession('b');
      const cluster = clusters.create('team');
      clusters.assign(a, cluster.id);
      clusters.assign(b, cluster.id);

      clusters.assign(b, null);
      expect(notices(mock, b).at(-1)?.meta?.kind).toBe('cluster_left');
      expect(notices(mock, a).at(-1)?.meta?.kind).toBe('member_left');
    });

    it('announces nothing when the cluster does not change', async () => {
      const a = await runningSession('a');
      const cluster = clusters.create('team');
      clusters.assign(a, cluster.id);
      const before = mock.delivered.length;
      clusters.assign(a, cluster.id);
      expect(mock.delivered).toHaveLength(before);
    });

    it('tells every member when the cluster is deleted', async () => {
      const a = await runningSession('a');
      const cluster = clusters.create('team');
      clusters.assign(a, cluster.id);
      clusters.remove(cluster.id);
      expect(notices(mock, a).at(-1)?.content).toMatch(/was deleted/);
    });

    it('briefs a session that starts up already in a cluster', async () => {
      mock.autoReply = false;
      const cluster = clusters.create('team');
      // Stopped at assignment, so there is nobody to tell yet.
      mock.createDelayMs = 30;
      const record = registry.create({ agentType: 'claude', workDir: dataDir, name: 'late' });
      clusters.assign(record.id, cluster.id);
      expect(notices(mock, record.id)).toHaveLength(0);

      await registry.whenSettled(record.id);
      expect(notices(mock, record.id)).toHaveLength(1);
      expect(notices(mock, record.id)[0].meta?.kind).toBe('cluster_joined');
    });

    it('does not count notices against the message limits', async () => {
      mock.autoReply = false;
      const a = await runningSession('a');
      const b = await runningSession('b');
      const cluster = clusters.create('team');
      clusters.assign(a, cluster.id);
      clusters.assign(b, cluster.id);
      for (let i = 0; i < PAIR_LIMIT.max; i++) await clusters.send(a, b, `msg ${i}`);
      expect(sessionMessages(mock)).toHaveLength(PAIR_LIMIT.max);
      expect(clusters.messages(cluster.id).every((m) => !m.blocked)).toBe(true);
    });
  });

  describe('agent routes (/internal)', () => {
    it('require the sender’s own channel token', async () => {
      const a = await runningSession('a');
      expect((await request(app).get(`/internal/adapters/claude/${a}/cluster`)).status).toBe(401);
      const wrong = await request(app)
        .get(`/internal/adapters/claude/${a}/cluster`)
        .set('authorization', 'Bearer token-someone-else');
      expect(wrong.status).toBe(401);
    });

    it('list members and send within the cluster', async () => {
      mock.autoReply = false;
      const a = await runningSession('a');
      const b = await runningSession('b');
      const cluster = clusters.create('team');
      clusters.assign(a, cluster.id);
      clusters.assign(b, cluster.id);
      const auth = { authorization: `Bearer token-${a}` };

      const peers = await request(app).get(`/internal/adapters/claude/${a}/cluster`).set(auth);
      expect(peers.status).toBe(200);
      expect(peers.body.cluster.name).toBe('team');
      expect(peers.body.members.map((m: { id: string; self: boolean }) => [m.id, m.self])).toEqual([
        [a, true],
        [b, false],
      ]);

      const sent = await request(app)
        .post(`/internal/adapters/claude/${a}/send`)
        .set(auth)
        .send({ to: 'b', text: 'hello' });
      expect(sent.status).toBe(202);
      expect(sent.body).toMatchObject({ to: b, hop: 1 });
    });

    it('answer 403 with the reason when the sender is in no cluster', async () => {
      const a = await runningSession('a');
      const res = await request(app)
        .post(`/internal/adapters/claude/${a}/send`)
        .set('authorization', `Bearer token-${a}`)
        .send({ to: 'b', text: 'hello' });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/not in a cluster/);
    });
  });
});

describe('channel /inject authorization', () => {
  it('accepts only the exact bearer token', () => {
    expect(injectAuthorized('Bearer secret', 'secret')).toBe(true);
    expect(injectAuthorized('Bearer wrong', 'secret')).toBe(false);
    expect(injectAuthorized('secret', 'secret')).toBe(false);
    expect(injectAuthorized(undefined, 'secret')).toBe(false);
  });

  it('fails closed when no token is configured', () => {
    expect(injectAuthorized('Bearer ', '')).toBe(false);
    expect(injectAuthorized(undefined, '')).toBe(false);
  });
});

describe('clusters shelved (default)', () => {
  it('serves no cluster routes and reports the feature off', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-shelved-'));
    try {
      const app = buildServer({
        dataDir,
        allowedRoots: [dataDir],
        rateLimit: false,
        adapters: { claude: new MockAdapter(), codex: new CodexAdapter() },
      });
      expect(app.locals.clusters).toBeUndefined();
      const features = (await request(app).get('/features')).body;
      expect(features.clusters).toBe(false);
      // The test's cwd is outside the only allowed root, so the root is the default.
      expect(features.defaultWorkDir).toBe(dataDir);
      expect((await request(app).post('/clusters').send({ name: 'x' })).status).toBe(404);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
