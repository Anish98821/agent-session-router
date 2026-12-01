import crypto from 'node:crypto';

/**
 * Constant-time bearer check for the channel subprocess's `POST /inject`.
 *
 * Lives in its own module rather than in `channelServer.ts` because that file
 * is a script with side effects (it exits without its env, and connects stdio
 * at import), so nothing can import it to test the check.
 *
 * With no token configured — a `.mcp.json` written by an older router — every
 * inject is refused rather than accepted. Failing closed is the point.
 */
export function injectAuthorized(header: string | undefined, expected: string): boolean {
  if (!expected || !header?.startsWith('Bearer ')) return false;
  const digest = (v: string) => crypto.createHash('sha256').update(v, 'utf-8').digest();
  return crypto.timingSafeEqual(digest(header.slice(7)), digest(expected));
}
