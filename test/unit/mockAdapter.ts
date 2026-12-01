import type { AdapterHandle, SessionAdapter } from '../../src/adapters/SessionAdapter.js';
import type {
  AdapterEvent,
  AgentType,
  CreateSessionInput,
  ReplyEvent,
  SessionRecord,
} from '../../src/types.js';
import { contentToText } from '../../src/lib/content.js';

/** Fast, in-memory stand-in for a real agent adapter — used to exercise the
 * router/registry/routes without spawning any real processes. */
export class MockAdapter implements SessionAdapter {
  readonly agentType: AgentType = 'claude';
  public delivered: AdapterEvent[] = [];
  public destroyed: string[] = [];
  /** workDirs create() was actually called with — lets a test assert that a
   * refused request never reached the adapter at all. */
  public created: string[] = [];
  private replyCallbacks = new Map<string, (reply: ReplyEvent) => void>();
  /** Set to make create() reject, exercising the failed-start path. */
  public createError: Error | null = null;
  /** Set to hold create() open, so tests can act while a session is `starting`. */
  public createDelayMs = 0;
  /** Session ids resume() was called with. */
  public resumed: string[] = [];
  /** Whether canResume() reports a record as resumable. A real adapter decides
   * this by looking at agent-owned state (for Claude, the transcript file). */
  public resumableSessions = new Set<string>();
  /** Set to make resume() reject, exercising the failed-relaunch path. */
  public resumeError: Error | null = null;
  /** Echo a reply to every delivered event (the default). Turned off by tests
   * that need deliveries without the reply path firing. */
  public autoReply = true;

  async create(_input: CreateSessionInput, sessionId: string): Promise<AdapterHandle> {
    this.created.push(_input.workDir);
    if (this.createDelayMs) await new Promise((r) => setTimeout(r, this.createDelayMs));
    if (this.createError) throw this.createError;
    return { sessionId, info: { channelPort: 0, mcpConfigPath: 'mock' } };
  }

  async deliver(handle: AdapterHandle, event: AdapterEvent): Promise<void> {
    this.delivered.push(event);
    // Synthesize a reply so tests can exercise the reply/callback path too.
    const cb = this.replyCallbacks.get(handle.sessionId);
    if (cb && this.autoReply) {
      cb({
        id: `rep_${event.id}`,
        sessionId: handle.sessionId,
        eventId: event.id,
        // contentToText, not string interpolation: `content` may be an array of
        // blocks now, and interpolating that yields "[object Object]" — which
        // would make every block-carrying test assert against a stringification
        // bug instead of the behaviour it meant to check.
        text: `echo: ${contentToText(event.content)}`,
        receivedAt: new Date().toISOString(),
      });
    }
  }

  onReply(handle: AdapterHandle, callback: (reply: ReplyEvent) => void): void {
    this.replyCallbacks.set(handle.sessionId, callback);
  }

  async resume(record: SessionRecord): Promise<AdapterHandle> {
    this.resumed.push(record.id);
    if (this.resumeError) throw this.resumeError;
    return { sessionId: record.id, info: { channelPort: 0, mcpConfigPath: 'mock' } };
  }

  canResume(record: SessionRecord): boolean {
    return this.resumableSessions.has(record.id);
  }

  async destroy(handle: AdapterHandle): Promise<void> {
    this.destroyed.push(handle.sessionId);
  }
}
