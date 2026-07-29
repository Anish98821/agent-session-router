import dns from 'node:dns/promises';
import net from 'node:net';
import { ValidationError } from './errors.js';

/**
 * Guards outbound requests to caller-supplied URLs (`callback_url` on the
 * webhook envelope).
 *
 * Without this the router will POST attacker-chosen JSON to any address the
 * machine can reach — cloud metadata endpoints, router admin pages, LAN
 * devices, and its own API. The check lives next to the request it guards so
 * the two cannot drift apart.
 */

const MAX_REDIRECTS = 3;

/** Ranges that must never be reachable from a caller-supplied URL. */
function isBlockedAddress(ip: string): boolean {
  // IPv4-mapped IPv6 would otherwise sail past a v4-only check while
  // resolving to loopback. BOTH spellings must be handled: the dotted form
  // ::ffff:127.0.0.1, and the hex form ::ffff:7f00:1 that the WHATWG URL
  // parser normalizes it to — checking only the dotted form leaves the bypass
  // wide open, since `new URL()` rewrites it before this ever sees it.
  const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mappedDotted) return isBlockedAddress(mappedDotted[1]);

  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (mappedHex) {
    const high = parseInt(mappedHex[1], 16);
    const low = parseInt(mappedHex[2], 16);
    return isBlockedAddress([high >> 8, high & 0xff, low >> 8, low & 0xff].join('.'));
  }

  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10) return true; // private
    if (a === 127) return true; // loopback
    if (a === 0) return true; // "this host"
    if (a === 169 && b === 254) return true; // link-local, incl. 169.254.169.254 cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // private
    if (a === 192 && b === 168) return true; // private
    if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
    if (a >= 224) return true; // multicast + reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (/^f[cd]/.test(lower)) return true; // unique-local
    if (/^fe[89ab]/.test(lower)) return true; // link-local
    if (/^ff/.test(lower)) return true; // multicast
    return false;
  }

  // Unparseable: fail closed.
  return true;
}

function isLoopbackLiteral(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || (net.isIPv4(host) && host.startsWith('127.'));
}

export interface CallbackUrlPolicy {
  /** Permit private/loopback/link-local targets. Off by default. */
  allowPrivate?: boolean;
}

/**
 * Validates scheme and destination address. Throws ValidationError so the
 * webhook POST fails with a 400 the caller actually sees, rather than the
 * request silently dying later inside a logged warning nobody reads.
 */
export async function assertSafeCallbackUrl(raw: string, policy: CallbackUrlPolicy = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ValidationError(`callback_url is not a valid URL: ${raw}`);
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ValidationError(`callback_url must be http(s), got: ${url.protocol}`);
  }

  // One rule, stated once: without the opt-in, callbacks must be https to a
  // public address. Loopback is a private address, so "http to loopback" is
  // covered by the opt-in too rather than being a second, separate exception.
  if (policy.allowPrivate) return url;

  if (url.protocol === 'http:') {
    throw new ValidationError(
      'callback_url must use https (set ROUTER_ALLOW_PRIVATE_CALLBACKS=1 to allow http/private targets)',
    );
  }

  if (isLoopbackLiteral(url.hostname)) {
    throw new ValidationError(
      'callback_url points at loopback; set ROUTER_ALLOW_PRIVATE_CALLBACKS=1 to permit this',
    );
  }

  // Resolve and check every address the name maps to — a name with both a
  // public and a private record must not pass on the strength of the public one.
  let addresses: string[];
  if (net.isIP(url.hostname.replace(/^\[|\]$/g, ''))) {
    addresses = [url.hostname.replace(/^\[|\]$/g, '')];
  } else {
    try {
      addresses = (await dns.lookup(url.hostname, { all: true })).map((entry) => entry.address);
    } catch {
      throw new ValidationError(`callback_url host does not resolve: ${url.hostname}`);
    }
  }

  for (const address of addresses) {
    if (isBlockedAddress(address)) {
      throw new ValidationError(
        `callback_url resolves to a private or reserved address (${address}); ` +
          'set ROUTER_ALLOW_PRIVATE_CALLBACKS=1 to permit this',
      );
    }
  }

  return url;
}

/**
 * POSTs to a validated callback URL, re-validating on every redirect hop.
 *
 * `redirect: 'manual'` is not optional: a 302 to http://169.254.169.254/ would
 * defeat an entry-point-only check completely.
 *
 * KNOWN LIMIT — deliberately not closed: validating the hostname and then
 * handing the URL to fetch lets the name be re-resolved, so a TTL-0 record can
 * answer public at check time and private at connect time (DNS rebinding).
 * Fully closing it means pinning the resolved address via a custom undici
 * Agent, which is a lot of machinery for a single-operator tool. What is here
 * stops every static target and every non-deliberate case; this comment exists
 * so the gap is a known limit rather than a check that merely looks complete.
 */
export async function postToCallbackUrl(
  raw: string,
  body: unknown,
  policy: CallbackUrlPolicy = {},
): Promise<Response> {
  let target = await assertSafeCallbackUrl(raw, policy);

  for (let hop = 0; ; hop += 1) {
    const res = await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });

    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) return res;

    if (hop >= MAX_REDIRECTS) {
      throw new ValidationError(`callback_url exceeded ${MAX_REDIRECTS} redirects`);
    }
    // Re-validate the hop, resolved against the current URL so a relative
    // Location is handled the same way a browser would.
    target = await assertSafeCallbackUrl(new URL(location, target).href, policy);
  }
}
