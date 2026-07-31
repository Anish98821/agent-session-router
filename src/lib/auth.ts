import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/**
 * Shared-secret auth for a single operator. Deliberately not user management:
 * there is one token, and anything holding it is the operator.
 *
 * The reason this lives in its own module rather than inline in an Express
 * middleware is that it has **two** call sites which must not drift — the
 * Express stack, and the raw `upgrade` handler in routes/terminal.ts, which
 * Express middleware never runs for. Auth added only as `app.use()` would
 * secure every REST route and leave the terminal socket — a live shell into an
 * agent — wide open, while making the app look secured.
 */

export const AUTH_COOKIE = 'asr_auth';

/** Constant-time, and length-independent: comparing the SHA-256 digests rather
 * than the raw strings keeps `timingSafeEqual` from throwing on a
 * different-length input, which would itself leak the token's length. */
export function secretsMatch(a: string, b: string): boolean {
  const digest = (value: string) => crypto.createHash('sha256').update(value, 'utf-8').digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key) out[key] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

/** Pulls a credential from either shape: a bearer header (curl, CI, webhook
 * senders) or the cookie (the browser — and therefore the WebSocket upgrade,
 * since the browser WebSocket API cannot set headers, which is exactly why a
 * bearer-only scheme would leave the terminal unable to authenticate at all). */
export function credentialFrom(req: Pick<IncomingMessage, 'headers'>): string | undefined {
  return presentedCredential(req)?.value;
}

/** Where a credential came from — the distinction the PIN lock is built on.
 *
 * A cookie means a browser; a bearer header means curl, CI or a webhook
 * sender. The PIN gates the former and never the latter, so switching a PIN on
 * cannot break every automated sender you have configured. Collapsing these
 * two back into a bare string is how that regression gets reintroduced. */
export type CredentialSource = 'bearer' | 'cookie';

export function presentedCredential(
  req: Pick<IncomingMessage, 'headers'>,
): { value: string; source: CredentialSource } | undefined {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const value = header.slice('Bearer '.length).trim();
    if (value) return { value, source: 'bearer' };
  }
  const cookie = parseCookies(req.headers.cookie);
  const value = cookie[AUTH_COOKIE];
  return value ? { value, source: 'cookie' } : undefined;
}

/** The unlock cookie, kept separate from the credential cookie on purpose: the
 * PIN is a second factor, so it must be revocable without touching the key. */
export const PIN_COOKIE = 'asr_pin';

export function pinCookieFrom(req: Pick<IncomingMessage, 'headers'>): string | undefined {
  return parseCookies(req.headers.cookie)[PIN_COOKIE] || undefined;
}

export function isAuthenticated(req: Pick<IncomingMessage, 'headers'>, token: string | undefined): boolean {
  // No token configured: auth is off entirely. index.ts refuses to start on a
  // non-loopback bind in that case, so this cannot silently expose anything.
  if (!token) return true;
  const presented = credentialFrom(req);
  return presented !== undefined && secretsMatch(presented, token);
}

/**
 * Fixed-window failure limiter, keyed by source address.
 *
 * Deliberately separate from any general request rate limiting: this one exists
 * only to make brute-forcing the token impractical, and counts *failures*, so a
 * busy authenticated client is never throttled by it.
 */
export class AuthFailureLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max = 10,
    private readonly windowMs = 60_000,
  ) {}

  private entry(key: string) {
    const now = Date.now();
    const existing = this.hits.get(key);
    if (!existing || now >= existing.resetAt) {
      const fresh = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(key, fresh);
      return fresh;
    }
    return existing;
  }

  isBlocked(key: string): boolean {
    return this.entry(key).count >= this.max;
  }

  /** Seconds the caller should wait — for a Retry-After header. */
  retryAfterSeconds(key: string): number {
    return Math.max(1, Math.ceil((this.entry(key).resetAt - Date.now()) / 1000));
  }

  recordFailure(key: string): void {
    this.entry(key).count += 1;
  }

  recordSuccess(key: string): void {
    this.hits.delete(key);
  }
}

/** Source key for the limiter.
 *
 * Uses the socket address, never `X-Forwarded-For`: that header is
 * client-settable, so keying on it would let an attacker rotate it to get
 * unlimited attempts — worse than no limiter at all. Behind a proxy every
 * request shares one key, which is the safe direction to be wrong in. */
export function sourceKey(req: IncomingMessage): string {
  return req.socket.remoteAddress ?? 'unknown';
}
