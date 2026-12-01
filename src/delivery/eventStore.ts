import type { AdapterEvent, ReplyEvent } from '../types.js';
import { contentByteSize } from '../lib/content.js';

interface SessionEvents {
  events: AdapterEvent[];
  replies: ReplyEvent[];
}

const MAX_PER_SESSION = 200;

/** A SECOND cap, on bytes, because the count cap stopped bounding memory the
 * moment `content` could carry an image.
 *
 * 200 text events is comfortably under a megabyte; 200 events each holding a
 * 4 MB base64 screenshot is 800 MB, in a process that also owns a pty and a
 * scrollback buffer per session. The count stays the primary limit — this only
 * engages for payloads big enough that keeping 200 of them would be a problem,
 * which in practice means images.
 *
 * Deliberately generous. It is a runaway guard, not a retention policy, and
 * evicting a screenshot the operator is still scrolled to in order to save a
 * few megabytes is the wrong trade for a single-operator local tool. */
const MAX_BYTES_PER_SESSION = 64 * 1024 * 1024;

/** In-memory ring buffer of recent events/replies per session, used by the
 * status endpoint when a webhook didn't include a callback_url. */
export class EventStore {
  private readonly bySession = new Map<string, SessionEvents>();

  private bucket(sessionId: string): SessionEvents {
    let b = this.bySession.get(sessionId);
    if (!b) {
      b = { events: [], replies: [] };
      this.bySession.set(sessionId, b);
    }
    return b;
  }

  recordEvent(event: AdapterEvent): void {
    const b = this.bucket(event.sessionId);
    b.events.push(event);
    if (b.events.length > MAX_PER_SESSION) b.events.splice(0, b.events.length - MAX_PER_SESSION);
    this.trimToByteBudget(b);
  }

  /** Drops oldest-first until the retained payload fits the budget.
   *
   * THE NEWEST EVENT IS NEVER DROPPED, even if it alone exceeds the budget. It
   * is the one just handed to us and the one about to be displayed; a store
   * that silently discards the event it was given is a worse failure than one
   * that briefly holds more than it meant to. What stops a single event from
   * being unboundedly large is the per-block cap at the route, not this. */
  private trimToByteBudget(b: SessionEvents): void {
    let total = 0;
    for (const e of b.events) total += contentByteSize(e.content);
    while (total > MAX_BYTES_PER_SESSION && b.events.length > 1) {
      total -= contentByteSize(b.events[0].content);
      b.events.shift();
    }
  }

  recordReply(reply: ReplyEvent): void {
    const b = this.bucket(reply.sessionId);
    b.replies.push(reply);
    if (b.replies.length > MAX_PER_SESSION) b.replies.splice(0, b.replies.length - MAX_PER_SESSION);
  }

  get(sessionId: string): SessionEvents {
    return this.bucket(sessionId);
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
  }
}
