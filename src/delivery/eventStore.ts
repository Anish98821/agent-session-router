import type { AdapterEvent, ReplyEvent } from '../types.js';

interface SessionEvents {
  events: AdapterEvent[];
  replies: ReplyEvent[];
}

const MAX_PER_SESSION = 200;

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
