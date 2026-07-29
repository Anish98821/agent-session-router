import { describe, expect, it } from 'vitest';
import { assertSafeCallbackUrl } from '../../src/lib/safeFetch.js';
import { ValidationError } from '../../src/lib/errors.js';

/**
 * `callback_url` arrives on the webhook envelope and was previously fetched
 * with only `z.string().url()` applied — so the router would POST
 * attacker-chosen JSON to any address the machine can reach: cloud metadata,
 * router admin pages, LAN devices, and its own API.
 */
describe('assertSafeCallbackUrl', () => {
  const reject = (url: string) => expect(assertSafeCallbackUrl(url)).rejects.toThrow(ValidationError);

  it('rejects non-http(s) schemes', async () => {
    for (const url of ['file:///etc/passwd', 'ftp://example.com/', 'gopher://example.com/']) {
      await expect(assertSafeCallbackUrl(url), url).rejects.toThrow(ValidationError);
    }
  });

  it('rejects plain http by default', async () => {
    await reject('http://example.com/hook');
  });

  it('rejects loopback', async () => {
    // Otherwise a webhook can make the router call its own API.
    await reject('https://127.0.0.1/x');
    await reject('https://localhost/x');
    await reject('https://[::1]/x');
  });

  it('rejects private and reserved ranges', async () => {
    for (const host of [
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.10',
      '100.64.0.1', // carrier-grade NAT
      '0.0.0.0',
      '224.0.0.1', // multicast
    ]) {
      await expect(assertSafeCallbackUrl(`https://${host}/hook`), host).rejects.toThrow(ValidationError);
    }
  });

  it('rejects the cloud metadata address specifically', async () => {
    // The single most valuable SSRF target on a hosted box.
    await reject('https://169.254.169.254/latest/meta-data/');
  });

  it('rejects IPv4-mapped IPv6 in BOTH spellings', async () => {
    // ::ffff:127.0.0.1 would sail past a v4-only check while resolving to
    // loopback. The catch: `new URL()` normalizes the dotted form to hex
    // (::ffff:7f00:1) before any check sees it, so guarding only the dotted
    // spelling leaves the bypass fully open. This caught exactly that bug.
    await reject('https://[::ffff:127.0.0.1]/x');
    await reject('https://[::ffff:7f00:1]/x');
    await reject('https://[::ffff:10.0.0.1]/x');
    await reject('https://[::ffff:a00:1]/x');
  });

  it('rejects IPv6 unique-local and link-local', async () => {
    await reject('https://[fd00::1]/x');
    await reject('https://[fe80::1]/x');
  });

  it('rejects a hostname that does not resolve', async () => {
    await reject('https://this-name-should-not-resolve.invalid/hook');
  });

  it('accepts a public https URL', async () => {
    const url = await assertSafeCallbackUrl('https://example.com/hook');
    expect(url.hostname).toBe('example.com');
  });

  it('permits private targets only with the explicit opt-out', async () => {
    // The local-development case, and the only way to reach a LAN endpoint.
    await expect(assertSafeCallbackUrl('http://127.0.0.1:9999/x', { allowPrivate: true })).resolves.toBeTruthy();
    await expect(assertSafeCallbackUrl('https://10.0.0.5/x', { allowPrivate: true })).resolves.toBeTruthy();
  });

  it('rejects a malformed URL', async () => {
    await reject('not a url');
  });
});
