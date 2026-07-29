import type { AdapterHandle, SessionAdapter } from '../adapters/SessionAdapter.js';
import { deliverReply } from '../delivery/callbackClient.js';
import type { EventStore } from '../delivery/eventStore.js';
import { SessionNotFoundError } from '../lib/errors.js';
import { newSessionId } from '../lib/ids.js';
import { logger } from '../lib/logger.js';
import { assertAllowedDirectory } from '../lib/workspaceRoots.js';
import { config } from '../config.js';
import type { CreateSessionInput, ReplyEvent, SessionRecord, SessionStatus } from '../types.js';
import { PersistenceStore } from './persistence.js';

export interface RegistryListFilter {
  agentType?: SessionRecord['agentType'];
  status?: SessionStatus;
}

export class SessionRegistry {
  private readonly records = new Map<string, SessionRecord>();
  private readonly handles = new Map<string, AdapterHandle>();
  /** In-flight background starts, keyed by session id (see whenSettled). */
  private readonly pending = new Map<string, Promise<void>>();
  private readonly store: PersistenceStore;
  private saveTimer: NodeJS.Timeout | null = null;

  private readonly allowedRoots: string[];

  constructor(
    private readonly adapters: Record<string, SessionAdapter>,
    dataDir: string,
    private readonly eventStore: EventStore,
    /** Directories a session may be rooted at. Defaults to config; injectable
     * so tests are deterministic across platforms (os.tmpdir() happens to sit
     * inside the home directory on Windows but not elsewhere). */
    allowedRoots: string[] = config.allowedRoots,
  ) {
    this.allowedRoots = allowedRoots;
    this.store = new PersistenceStore(dataDir);
    this.restore();
  }

  private restore(): void {
    for (const record of this.store.load()) {
      // We never re-attach to orphaned processes in v1 — any record left
      // "running" from a previous router process is dead by construction.
      if (record.status === 'running' || record.status === 'starting') {
        record.status = 'stopped';
        record.lastError = 'Router restarted; session was not reattached.';
      }
      this.records.set(record.id, record);
    }
    logger.info('Session registry restored', { count: this.records.size });
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        this.store.save([...this.records.values()]);
      } catch (err) {
        // A save failure (e.g. data dir removed) must not crash the process
        // from inside a bare timer callback — log and move on.
        logger.warn('Failed to persist session snapshot', { error: String(err) });
      }
    }, 500);
    this.saveTimer.unref?.();
  }

  /** Flushes any pending debounced save immediately and cancels the timer.
   * Useful for tests and for a clean shutdown path. */
  flush(): void {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      this.store.save([...this.records.values()]);
    } catch (err) {
      logger.warn('Failed to persist session snapshot during flush', { error: String(err) });
    }
  }

  private getAdapter(agentType: string): SessionAdapter {
    const adapter = this.adapters[agentType];
    if (!adapter) throw new Error(`No adapter registered for agentType "${agentType}"`);
    return adapter;
  }

  /**
   * Registers the session and returns immediately in `starting`, spawning the
   * agent in the background. Spawning a Claude session takes seconds (pty
   * boot -> MCP handshake -> channel port bind), and blocking the HTTP
   * response for that long left the caller — and the webui's create dialog —
   * stuck with no feedback. Failures land on the record as
   * `status: 'error'` + `lastError` instead of rejecting, so they surface in
   * the session list rather than as a lost HTTP error.
   *
   * Callers that need the terminal state (tests, scripts) await
   * `whenSettled(id)`.
   */
  create(input: CreateSessionInput): SessionRecord {
    const adapter = this.getAdapter(input.agentType);

    // workDir policy is the ROUTER's, not an agent's, so it is enforced here
    // rather than in adapter.preflight — otherwise every future adapter has to
    // reimplement it and one that forgets is silently insecure. Runs before
    // preflight so nothing agent-specific happens for a path we will refuse,
    // and the caller gets a synchronous 400/403 instead of a 201 that dies.
    // The resolved (symlink-free) path is what gets recorded and spawned in.
    const workDir = assertAllowedDirectory(input.workDir, this.allowedRoots);
    input = { ...input, workDir };

    // Adapters that can never start (the Codex stub) reject here, before a
    // record exists, so the API keeps returning a synchronous 501 rather than
    // a 201 that immediately flips to error.
    adapter.preflight?.(input);

    const id = newSessionId();
    const now = new Date().toISOString();
    const record: SessionRecord = {
      id,
      agentType: input.agentType,
      status: 'starting',
      createdAt: now,
      updatedAt: now,
      workDir: input.workDir,
      metadata: input.metadata ?? {},
      adapterInfo: {},
    };
    this.records.set(id, record);
    this.scheduleSave();

    this.pending.set(
      id,
      this.startSession(adapter, input, id).finally(() => {
        this.pending.delete(id);
      }),
    );

    return record;
  }

  private async startSession(adapter: SessionAdapter, input: CreateSessionInput, id: string): Promise<void> {
    try {
      const handle = await adapter.create(input, id);

      // The session may have been deleted while it was still starting. The
      // handle only exists now, so nothing else can clean it up — tear it
      // down here or the spawned process is orphaned.
      if (!this.records.has(id)) {
        logger.info('Session removed while starting; destroying freshly created handle', { sessionId: id });
        await adapter.destroy(handle).catch((err) => {
          logger.error('Failed to destroy handle for removed session', { sessionId: id, error: String(err) });
        });
        return;
      }

      this.handles.set(id, handle);
      adapter.onReply(handle, (reply: ReplyEvent) => {
        this.eventStore.recordReply(reply);
        void deliverReply(reply);
      });
      this.patch(id, { status: 'running', adapterInfo: handle.info });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn('Session failed to start', { sessionId: id, error: message });
      this.patch(id, { status: 'error', lastError: message });
    }
  }

  /** Applies an update only if the record still exists — a session deleted
   * mid-start must not be resurrected by a late status write. */
  private patch(id: string, changes: Partial<SessionRecord>): void {
    const existing = this.records.get(id);
    if (!existing) return;
    this.records.set(id, { ...existing, ...changes, updatedAt: new Date().toISOString() });
    this.scheduleSave();
  }

  /** Resolves once the background start for `id` has settled (running or
   * error). Resolves immediately for ids that are not starting. */
  async whenSettled(id: string): Promise<void> {
    await this.pending.get(id);
  }

  get(id: string): SessionRecord {
    const record = this.records.get(id);
    if (!record) throw new SessionNotFoundError(id);
    return record;
  }

  tryGet(id: string): SessionRecord | undefined {
    return this.records.get(id);
  }

  getHandle(id: string): AdapterHandle | undefined {
    return this.handles.get(id);
  }

  list(filter?: RegistryListFilter): SessionRecord[] {
    return [...this.records.values()].filter((r) => {
      if (filter?.agentType && r.agentType !== filter.agentType) return false;
      if (filter?.status && r.status !== filter.status) return false;
      return true;
    });
  }

  async remove(id: string): Promise<void> {
    const record = this.get(id);
    const handle = this.handles.get(id);
    if (handle) {
      const adapter = this.getAdapter(record.agentType);
      await adapter.destroy(handle);
      this.handles.delete(id);
    }
    this.records.delete(id);
    this.scheduleSave();
  }
}
