import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildServer } from '../../src/server.js';
import { CodexAdapter } from '../../src/adapters/codex/CodexAdapter.js';
import { EventStore } from '../../src/delivery/eventStore.js';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_BLOCKS,
  contentByteSize,
  contentToText,
  toContentBlocks,
} from '../../src/lib/content.js';
import type { AdapterEvent } from '../../src/types.js';
import { MockAdapter } from './mockAdapter.js';

/** A 1x1 PNG. Real base64 rather than a placeholder string, so the strict
 * encoding check in lib/content.ts is exercised by something that would
 * actually decode. */
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('content blocks (task 0061)', () => {
  describe('lib/content', () => {
    it('collapses both spellings of content to one array of blocks', () => {
      expect(toContentBlocks('hello')).toEqual([{ type: 'text', text: 'hello' }]);

      const blocks = [{ type: 'text' as const, text: 'hello' }];
      // Already-blocks passes through as the same value, so callers can rely on
      // this being cheap rather than a copy per render/deliver.
      expect(toContentBlocks(blocks)).toBe(blocks);
    });

    it('renders images as a placeholder in text, rather than dropping them', () => {
      const text = contentToText([
        { type: 'text', text: 'build failed' },
        { type: 'image', data: PNG_1X1, mimeType: 'image/png' },
      ]);
      // The point: a log line that says only "build failed" when a screenshot
      // was also attached describes the event inaccurately.
      expect(text).toBe('build failed\n[image: image/png]');
    });

    it('counts the base64 payload toward an event size', () => {
      expect(contentByteSize('abc')).toBe(3);
      expect(contentByteSize([{ type: 'image', data: PNG_1X1, mimeType: 'image/png' }])).toBe(
        PNG_1X1.length,
      );
    });

    it('does not allow svg, which can carry script', () => {
      // Event content arrives from an external webhook sender and the web UI
      // turns it back into a data: URL, so this is the load-bearing half of the
      // mime allowlist rather than a formatting preference.
      expect(ALLOWED_IMAGE_MIME_TYPES).not.toContain('image/svg+xml');
    });
  });

  describe('POST /webhooks/:id', () => {
    let dataDir: string;
    let app: ReturnType<typeof buildServer>;
    let mock: MockAdapter;

    beforeEach(() => {
      dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-content-'));
      mock = new MockAdapter();
      app = buildServer({
        dataDir,
        allowedRoots: [dataDir],
        rateLimit: false,
        adapters: { claude: mock, codex: new CodexAdapter() },
      });
    });

    afterEach(() => {
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    async function newSession(): Promise<string> {
      const created = await request(app)
        .post('/sessions')
        .send({ agentType: 'claude', workDir: dataDir });
      return created.body.id as string;
    }

    it('still accepts a bare string, unchanged', async () => {
      // The regression this guards: widening the type is only safe if every
      // sender written before it keeps working. This is the shape `curl -d
      // 'text'` and the lenient raw-body path both produce.
      const id = await newSession();
      const res = await request(app).post(`/webhooks/${id}`).send({ content: 'build failed' });

      expect(res.status).toBe(202);
      expect(mock.delivered[0].content).toBe('build failed');
    });

    it('accepts an image block and delivers it to the adapter as blocks', async () => {
      const id = await newSession();
      const content = [
        { type: 'text', text: 'here is the annotated screenshot' },
        { type: 'image', data: PNG_1X1, mimeType: 'image/png' },
      ];

      const res = await request(app).post(`/webhooks/${id}`).send({ content });
      expect(res.status).toBe(202);

      // Delivered UNTRANSLATED — the block shape is MCP's precisely so the hop
      // into the channel does not have to convert.
      expect(mock.delivered[0].content).toEqual(content);

      // And retrievable, so the web UI timeline has something to render.
      const events = await request(app).get(`/sessions/${id}/events`);
      expect(events.body.events[0].content).toEqual(content);
    });

    it('rejects a data: URL prefix instead of quietly repairing it', async () => {
      const id = await newSession();
      const res = await request(app)
        .post(`/webhooks/${id}`)
        .send({
          content: [{ type: 'image', data: `data:image/png;base64,${PNG_1X1}`, mimeType: 'image/png' }],
        });

      expect(res.status).toBe(400);
      // The message has to say what to do, or the sender just tries again.
      expect(res.body.error).toMatch(/data: URL/);
    });

    it('rejects an svg image block', async () => {
      const id = await newSession();
      const res = await request(app)
        .post(`/webhooks/${id}`)
        .send({
          content: [
            { type: 'image', data: Buffer.from('<svg/>').toString('base64'), mimeType: 'image/svg+xml' },
          ],
        });
      expect(res.status).toBe(400);
    });

    it('rejects an unknown block type rather than passing it through half-understood', async () => {
      const id = await newSession();
      const res = await request(app)
        .post(`/webhooks/${id}`)
        .send({ content: [{ type: 'video', data: PNG_1X1, mimeType: 'video/mp4' }] });

      expect(res.status).toBe(400);
      expect(mock.delivered).toHaveLength(0);
    });

    it('rejects more blocks than the cap, so many small legal blocks are not a loophole', async () => {
      const id = await newSession();
      const content = Array.from({ length: MAX_BLOCKS + 1 }, () => ({ type: 'text', text: 'x' }));

      const res = await request(app).post(`/webhooks/${id}`).send({ content });
      expect(res.status).toBe(400);
    });

    it('rejects an empty content array', async () => {
      const id = await newSession();
      const res = await request(app).post(`/webhooks/${id}`).send({ content: [] });
      expect(res.status).toBe(400);
    });
  });

  describe('EventStore byte budget', () => {
    function eventWithBytes(id: string, bytes: number): AdapterEvent {
      return {
        id,
        sessionId: 'sess_1',
        content: [{ type: 'image', data: 'a'.repeat(bytes), mimeType: 'image/png' }],
        receivedAt: new Date().toISOString(),
      };
    }

    it('evicts oldest events once the retained payload is too large', () => {
      const store = new EventStore();
      // 24 x 4MB = 96MB against a 64MB budget, well inside the 200-event count
      // cap — so if this evicts anything, it is the byte budget doing it.
      for (let i = 0; i < 24; i += 1) store.recordEvent(eventWithBytes(`evt_${i}`, 4 * 1024 * 1024));

      const kept = store.get('sess_1').events;
      expect(kept.length).toBeLessThan(24);
      // Oldest-first: the newest must survive, the first must not.
      expect(kept.at(-1)!.id).toBe('evt_23');
      expect(kept.some((e) => e.id === 'evt_0')).toBe(false);
    });

    it('never drops the event it was just handed, even if it alone exceeds the budget', () => {
      const store = new EventStore();
      store.recordEvent(eventWithBytes('evt_huge', 80 * 1024 * 1024));

      // A store that silently discards the event it was given is a worse
      // failure than one that briefly holds more than it meant to.
      expect(store.get('sess_1').events.map((e) => e.id)).toEqual(['evt_huge']);
    });

    it('leaves ordinary text traffic to the count cap', () => {
      const store = new EventStore();
      for (let i = 0; i < 50; i += 1) {
        store.recordEvent({
          id: `evt_${i}`,
          sessionId: 'sess_1',
          content: 'a short text event',
          receivedAt: new Date().toISOString(),
        });
      }
      expect(store.get('sess_1').events).toHaveLength(50);
    });
  });
});
