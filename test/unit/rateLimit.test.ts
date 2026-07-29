import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildServer } from '../../src/server.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { MockAdapter } from './mockAdapter.js';

/** POST /sessions spawns a pty and a Claude cold start, so an unbounded loop
 * against it is a local denial of service — and the same cap is the runaway
 * guardrail the future `spawn_session` MCP tool will need. */
describe('rate limiting', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'asr-rl-')));
    app = buildServer({
      dataDir,
      allowedRoots: [dataDir],
      adapters: { claude: new MockAdapter(), codex: new CodexAdapter() },
    });
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('429s once session creation exceeds its cap, with a Retry-After', async () => {
    let last = await request(app).post('/sessions').send({ agentType: 'claude', workDir: dataDir });
    expect(last.status).toBe(201);

    for (let i = 0; i < 15; i += 1) {
      last = await request(app).post('/sessions').send({ agentType: 'claude', workDir: dataDir });
    }
    expect(last.status).toBe(429);
    expect(last.headers['retry-after']).toBeDefined();
  });

  it('does not apply the session cap to reads', async () => {
    // The expensive route is the one that needs a tight cap; listing is not it.
    for (let i = 0; i < 30; i += 1) {
      const res = await request(app).get('/sessions');
      expect(res.status).toBe(200);
    }
  });
});
