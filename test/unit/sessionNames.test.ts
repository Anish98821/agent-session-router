import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { SessionRegistry } from '../../src/registry/SessionRegistry.js';
import { EventStore } from '../../src/delivery/eventStore.js';
import { buildServer } from '../../src/server.js';
import { MAX_SESSION_NAME_LENGTH, normalizeSessionName } from '../../src/lib/sessionName.js';
import { ValidationError } from '../../src/lib/errors.js';
import { MockAdapter } from './mockAdapter.js';

describe('normalizeSessionName', () => {
  it('trims, and treats blank, empty and null alike as "no name"', () => {
    expect(normalizeSessionName('  nightly build  ')).toBe('nightly build');
    // All four have to collapse to the same thing, or "clear the name" becomes
    // a separate code path at every call site that can disagree with itself.
    expect(normalizeSessionName('')).toBeUndefined();
    expect(normalizeSessionName('   ')).toBeUndefined();
    expect(normalizeSessionName(null)).toBeUndefined();
    expect(normalizeSessionName(undefined)).toBeUndefined();
  });

  it('measures the length AFTER trimming', () => {
    const atLimit = 'x'.repeat(MAX_SESSION_NAME_LENGTH);
    expect(normalizeSessionName(`  ${atLimit}  `)).toBe(atLimit);
    expect(() => normalizeSessionName(`${atLimit}x`)).toThrow(ValidationError);
  });

  it('refuses control characters rather than stripping them', () => {
    expect(() => normalizeSessionName('two\nlines')).toThrow(ValidationError);
    expect(() => normalizeSessionName('esc\x1b[31m')).toThrow(ValidationError);
  });

  it('refuses a bidi override, which would re-order how the name renders', () => {
    // U+202E reverses the display of everything after it, so a session can be
    // made to READ as a different one in the rail and — the part that matters —
    // in the delete confirmation, which names the session in its prose.
    expect(() => normalizeSessionName('api‮gnitset')).toThrow(ValidationError);
  });
});

describe('session names in the registry', () => {
  let dataDir: string;
  let adapter: MockAdapter;
  let registry: SessionRegistry;

  function open(): SessionRegistry {
    return new SessionRegistry({ claude: adapter, codex: adapter }, dataDir, new EventStore(), [
      dataDir,
    ]);
  }

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-names-'));
    adapter = new MockAdapter();
    registry = open();
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('records a name given at creation', () => {
    const record = registry.create({ agentType: 'claude', workDir: dataDir, name: '  api work ' });
    expect(record.name).toBe('api work');
  });

  it('accepts metadata.name from callers written before names were a field', () => {
    const record = registry.create({
      agentType: 'claude',
      workDir: dataDir,
      metadata: { name: 'legacy label', owner: 'anish' },
    });
    expect(record.name).toBe('legacy label');
    // The rest of the bag is untouched — it belongs to whoever sent it.
    expect(record.metadata.owner).toBe('anish');
  });

  it('lets an explicit name win over the metadata alias', () => {
    const record = registry.create({
      agentType: 'claude',
      workDir: dataDir,
      name: 'explicit',
      metadata: { name: 'alias' },
    });
    expect(record.name).toBe('explicit');
  });

  it('refuses a bad name before it spawns anything', () => {
    expect(() =>
      registry.create({ agentType: 'claude', workDir: dataDir, name: 'x'.repeat(200) }),
    ).toThrow(ValidationError);
    // The point of validating up front: no record, and nothing was launched.
    expect(registry.list()).toHaveLength(0);
    expect(adapter.created).toHaveLength(0);
  });

  it('renames a session at any status, including one that failed to start', async () => {
    adapter.createError = new Error('channel never came up');
    const record = registry.create({ agentType: 'claude', workDir: dataDir });
    await registry.whenSettled(record.id);
    expect(registry.get(record.id).status).toBe('error');

    // Labelling the session you are debugging is the case this exists for, so a
    // dead session must still be renameable.
    const renamed = registry.rename(record.id, 'the one that broke');
    expect(renamed.name).toBe('the one that broke');
  });

  it('clears the name when renamed to empty or null', () => {
    const record = registry.create({ agentType: 'claude', workDir: dataDir, name: 'temp' });
    expect(registry.rename(record.id, '').name).toBeUndefined();

    registry.rename(record.id, 'again');
    expect(registry.rename(record.id, null).name).toBeUndefined();
  });

  it('throws for an unknown id rather than inventing a record', () => {
    expect(() => registry.rename('sess_nope', 'x')).toThrow();
  });

  /**
   * The regression this whole alias-stripping business exists for.
   *
   * `restore` promotes `metadata.name` onto any record with no name of its own,
   * and an undefined name is not serialised at all — so without the strip in
   * `rename`, clearing a name looked like it worked and then silently came back
   * on the next router restart, which is the hardest kind of bug to believe.
   */
  it('keeps a cleared name cleared across a restart', () => {
    const record = registry.create({
      agentType: 'claude',
      workDir: dataDir,
      metadata: { name: 'from the bag' },
    });
    expect(record.name).toBe('from the bag');

    registry.rename(record.id, null);
    registry.flush();

    expect(open().get(record.id).name).toBeUndefined();
  });

  it('promotes a legacy metadata.name on restore, so existing names survive an upgrade', () => {
    const record = registry.create({ agentType: 'claude', workDir: dataDir });
    registry.flush();

    // Rewrite the snapshot as an older build would have left it: a name in the
    // metadata bag and no name field at all.
    const file = path.join(dataDir, 'sessions.json');
    const snapshot = JSON.parse(fs.readFileSync(file, 'utf8')) as Array<Record<string, unknown>>;
    for (const entry of snapshot) {
      delete entry.name;
      entry.metadata = { name: 'named before the upgrade' };
    }
    fs.writeFileSync(file, JSON.stringify(snapshot));

    expect(open().get(record.id).name).toBe('named before the upgrade');
  });
});

describe('PATCH /sessions/:id', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-names-http-'));
    app = buildServer({
      dataDir,
      allowedRoots: [dataDir],
      rateLimit: false,
      adapters: { claude: new MockAdapter(), codex: new MockAdapter() },
    });
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function createSession(): Promise<string> {
    const res = await request(app).post('/sessions').send({ agentType: 'claude', workDir: dataDir });
    return res.body.id as string;
  }

  it('renames and returns the updated record', async () => {
    const id = await createSession();
    const res = await request(app).patch(`/sessions/${id}`).send({ name: 'nightly deploy' });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('nightly deploy');

    expect((await request(app).get(`/sessions/${id}`)).body.name).toBe('nightly deploy');
  });

  it('takes null as "clear it"', async () => {
    const id = await createSession();
    await request(app).patch(`/sessions/${id}`).send({ name: 'temp' });

    const res = await request(app).patch(`/sessions/${id}`).send({ name: null });
    expect(res.status).toBe(200);
    expect(res.body.name).toBeUndefined();
  });

  it('400s a body that omits name entirely, rather than quietly doing nothing', async () => {
    // A 200 here would hide a client sending the wrong shape — the operator
    // sees a successful request and an unchanged name and blames the server.
    const id = await createSession();
    expect((await request(app).patch(`/sessions/${id}`).send({})).status).toBe(400);
    expect((await request(app).patch(`/sessions/${id}`).send({ nmae: 'typo' })).status).toBe(400);
  });

  it('400s an invalid name', async () => {
    const id = await createSession();
    const res = await request(app).patch(`/sessions/${id}`).send({ name: 'x'.repeat(200) });
    expect(res.status).toBe(400);
  });

  it('404s an unknown session, checked before the name is validated', async () => {
    // The resource not existing is the more fundamental complaint: answering
    // 400 would send the caller looking at a name that was never the problem.
    const res = await request(app).patch('/sessions/sess_nope').send({ name: 'x'.repeat(200) });
    expect(res.status).toBe(404);
  });
});
