import { describe, expect, it, vi } from 'vitest';
import { isLoopbackHost } from '../../src/lib/net.js';

/** The router has no authentication and can spawn processes, browse the
 * filesystem and (via the terminal socket) hand out keystroke access to a live
 * agent. The default bind therefore has to be loopback, and the "is this
 * exposed?" check has to fail safe. */
describe('isLoopbackHost', () => {
  it('recognises the loopback forms', () => {
    for (const host of ['127.0.0.1', '127.1.2.3', 'localhost', 'LOCALHOST', '::1', '[::1]']) {
      expect(isLoopbackHost(host), host).toBe(true);
    }
  });

  it('treats anything reachable from the network as exposed', () => {
    for (const host of ['0.0.0.0', '192.168.1.10', '::', '10.0.0.5', 'example.com']) {
      expect(isLoopbackHost(host), host).toBe(false);
    }
  });

  it('fails safe on values it does not recognise', () => {
    // An unparseable host must warn rather than pass silently as "safe".
    expect(isLoopbackHost('')).toBe(false);
    expect(isLoopbackHost('127.0.0.1.evil.com')).toBe(false);
  });
});

describe('config bind host', () => {
  it('defaults to loopback and is overridable by ROUTER_HOST', async () => {
    const previous = process.env.ROUTER_HOST;
    try {
      // config.ts reads env at module-evaluation time, so each case needs a
      // fresh module registry rather than a re-import of the cached one.
      delete process.env.ROUTER_HOST;
      vi.resetModules();
      const fresh = await import('../../src/config.js');
      expect(fresh.config.host).toBe('127.0.0.1');

      process.env.ROUTER_HOST = '0.0.0.0';
      vi.resetModules();
      const exposed = await import('../../src/config.js');
      expect(exposed.config.host).toBe('0.0.0.0');
      expect(isLoopbackHost(exposed.config.host)).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.ROUTER_HOST;
      else process.env.ROUTER_HOST = previous;
    }
  });
});
