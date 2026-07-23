import type { AdapterHandle, SessionAdapter } from '../../src/adapters/SessionAdapter.js';
import type { AdapterEvent, AgentType, CreateSessionInput, ReplyEvent } from '../../src/types.js';

/** Fast, in-memory stand-in for a real agent adapter — used to exercise the
 * router/registry/routes without spawning any real processes. */
export class MockAdapter implements SessionAdapter {
  readonly agentType: AgentType = 'claude';
  public delivered: AdapterEvent[] = [];
  public destroyed: string[] = [];
  private replyCallbacks = new Map<string, (reply: ReplyEvent) => void>();

  async create(_input: CreateSessionInput, sessionId: string): Promise<AdapterHandle> {
    return { sessionId, info: { channelPort: 0, mcpConfigPath: 'mock' } };
  }

  async deliver(handle: AdapterHandle, event: AdapterEvent): Promise<void> {
    this.delivered.push(event);
    // Synthesize a reply so tests can exercise the reply/callback path too.
    const cb = this.replyCallbacks.get(handle.sessionId);
    if (cb) {
      cb({
        id: `rep_${event.id}`,
        sessionId: handle.sessionId,
        eventId: event.id,
        text: `echo: ${event.content}`,
        receivedAt: new Date().toISOString(),
      });
    }
  }

  onReply(handle: AdapterHandle, callback: (reply: ReplyEvent) => void): void {
    this.replyCallbacks.set(handle.sessionId, callback);
  }

  async destroy(handle: AdapterHandle): Promise<void> {
    this.destroyed.push(handle.sessionId);
  }
}
