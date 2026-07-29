import { NotImplementedError } from '../../lib/errors.js';
import type { CreateSessionInput, ReplyEvent, AdapterEvent } from '../../types.js';
import type { AdapterHandle, SessionAdapter } from '../SessionAdapter.js';

/**
 * Codex CLI adapter — NOT YET IMPLEMENTED (planned for v1.1).
 *
 * Real implementation should bridge to `codex app-server` (JSON-RPC 2.0 over
 * stdio or `--listen ws://`), using:
 *   - `turn/steer` to push input into an in-flight turn (closest analog to
 *     Claude Code Channels' live push into a running session)
 *   - `thread/inject_items` to append raw items to a loaded thread's history
 *     when there's no active turn to steer
 *   - notifications `thread/started` / `turn/completed` / `item/completed`
 *     as the reply-detection mechanism, feeding into onReply()
 *   - fallback: `codex exec resume <session-id> "<prompt>"` for a weaker but
 *     simpler path (spawns a new process per delivery rather than pushing
 *     into a live one)
 *
 * Prior art worth studying first: raysonmeng/agent-bridge (npm
 * @raysonmeng/agentbridge) — an existing community bridge between Claude
 * Code Channels and the Codex app-server.
 */
export class CodexAdapter implements SessionAdapter {
  readonly agentType = 'codex' as const;

  /** Fails before a session record is created, so callers keep getting a
   * synchronous 501 rather than a 201 that instantly flips to error. */
  preflight(_input: CreateSessionInput): void {
    throw new NotImplementedError(
      'CodexAdapter: Codex CLI adapter is not implemented yet (planned for v1.1, see class doc comment).',
    );
  }

  async create(_input: CreateSessionInput, _sessionId: string): Promise<AdapterHandle> {
    throw new NotImplementedError(
      'CodexAdapter.create: Codex CLI adapter is not implemented yet (planned for v1.1, see class doc comment).',
    );
  }

  async deliver(_handle: AdapterHandle, _event: AdapterEvent): Promise<void> {
    throw new NotImplementedError('CodexAdapter.deliver: not implemented.');
  }

  onReply(_handle: AdapterHandle, _callback: (reply: ReplyEvent) => void): void {
    throw new NotImplementedError('CodexAdapter.onReply: not implemented.');
  }

  async destroy(_handle: AdapterHandle): Promise<void> {
    throw new NotImplementedError('CodexAdapter.destroy: not implemented.');
  }
}
