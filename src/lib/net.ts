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
