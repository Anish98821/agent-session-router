import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliverReply, registerCallback } from '../../src/delivery/callbackClient.js';
import { config } from '../../src/config.js';
import type { ReplyEvent } from '../../src/types.js';

/** These cover delivery mechanics — registration, JSON body, failure handling.
 * The SSRF policy that decides *which* URLs may be fetched at all is a separate
 * concern with its own suite (safeFetch.test.ts), so these opt into private
 * targets rather than fighting it with contrived public hostnames. */
describe('callbackClient', () => {
  const originalFetch = global.fetch;
  const originalAllowPrivate = config.allowPrivateCallbacks;

  beforeEach(() => {
    config.allowPrivateCallbacks = true;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    config.allowPrivateCallbacks = originalAllowPrivate;
  });

  it('POSTs the reply JSON to the registered callback_url', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    global.fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body) });
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;

    const reply: ReplyEvent = { id: 'r1', sessionId: 's1', eventId: 'e1', text: 'hi', receivedAt: 'now' };
    registerCallback('e1', 'http://example.test/callback');

    const delivered = await deliverReply(reply);
    expect(delivered).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://example.test/callback');
    expect(JSON.parse(calls[0].body)).toEqual(reply);
  });

  it('returns false and does not throw when no callback was registered for the event', async () => {
    const reply: ReplyEvent = { id: 'r2', sessionId: 's1', eventId: 'unregistered', text: 'hi', receivedAt: 'now' };
    const delivered = await deliverReply(reply);
    expect(delivered).toBe(false);
  });

  it('does not throw when the callback URL is unreachable', async () => {
    global.fetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;

    const reply: ReplyEvent = { id: 'r3', sessionId: 's1', eventId: 'e3', text: 'hi', receivedAt: 'now' };
    registerCallback('e3', 'http://example.test/dead');

    // Must not reject the promise even though the underlying fetch throws —
    // a dead callback URL can't be allowed to crash the router.
    await expect(deliverReply(reply)).resolves.toBe(false);
  });
});
