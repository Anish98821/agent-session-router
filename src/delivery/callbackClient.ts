import { config } from '../config.js';
import { logger } from '../lib/logger.js';
import { postToCallbackUrl } from '../lib/safeFetch.js';
import type { ReplyEvent } from '../types.js';

const pending = new Map<string, string>(); // eventId -> callback_url

export function registerCallback(eventId: string, callbackUrl: string): void {
  pending.set(eventId, callbackUrl);
}

/** POSTs a reply to its originating webhook's callback_url, if one was registered.
 * Never throws — failures are logged, not propagated, so a dead callback URL
 * can't take down the router. */
export async function deliverReply(reply: ReplyEvent): Promise<boolean> {
  const callbackUrl = reply.eventId ? pending.get(reply.eventId) : undefined;
  if (!callbackUrl) return false;

  try {
    // Validated again here, not just at registration: this is the call that
    // actually opens a socket, and redirects are re-checked per hop.
    const res = await postToCallbackUrl(callbackUrl, reply, {
      allowPrivate: config.allowPrivateCallbacks,
    });
    if (!res.ok) {
      logger.warn('Callback URL responded with non-2xx', { callbackUrl, status: res.status });
    }
    return true;
  } catch (err) {
    logger.warn('Failed to deliver reply to callback_url', { callbackUrl, error: String(err) });
    return false;
  } finally {
    if (reply.eventId) pending.delete(reply.eventId);
  }
}
