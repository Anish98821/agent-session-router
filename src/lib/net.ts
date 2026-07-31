/** Whether a bind address keeps the server reachable only from this machine.
 *
 * Used to decide whether to warn loudly at startup. Deliberately conservative:
 * anything not recognisably loopback is treated as exposed, so a novel or
 * malformed value warns rather than passing silently. */
export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '::ffff:127.0.0.1') return true;
  // The whole 127.0.0.0/8 block is loopback, not just 127.0.0.1.
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/** Headers that only a proxy, tunnel or CDN adds. */
const PROXY_HEADERS = [
  'cf-connecting-ip',
  'cf-ray',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-host',
  'x-real-ip',
  'forwarded',
] as const;

/**
 * Whether a request reached us through a proxy — and therefore did **not**
 * originate on this machine, whatever its socket address says.
 *
 * This exists because `cloudflared` connects to the router *from localhost*, so
 * `req.socket.remoteAddress` is `127.0.0.1` for every request arriving through
 * a tunnel, including one from the other side of the world. Any guard that
 * reads "loopback socket" as "the operator is at the keyboard" is defeated by
 * simply running a tunnel.
 *
 * **The asymmetry that makes trusting these headers sound here:** using them to
 * DENY is safe even though using them to ALLOW is not. They are client-settable,
 * so a forged one can only ever cause a *refusal* — never an escalation. That is
 * the exact mirror of `sourceKey()` in lib/auth.ts, which refuses to key rate
 * limits on `X-Forwarded-For` precisely because that would be trusting the
 * header to *permit* something. The two rules look contradictory and are not:
 * don't unify them.
 */
export function arrivedViaProxy(req: { headers: NodeJS.Dict<string | string[]> }): boolean {
  return PROXY_HEADERS.some((header) => req.headers[header] !== undefined);
}

/** True only for a request that genuinely originated on this machine. */
export function isLocalRequest(req: {
  headers: NodeJS.Dict<string | string[]>;
  socket: { remoteAddress?: string };
}): boolean {
  if (arrivedViaProxy(req)) return false;
  return isLoopbackHost(req.socket.remoteAddress ?? '');
}
