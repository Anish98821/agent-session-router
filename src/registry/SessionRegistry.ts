import type { AdapterHandle, SessionAdapter } from '../adapters/SessionAdapter.js';
import { deliverReply } from '../delivery/callbackClient.js';
import type { EventStore } from '../delivery/eventStore.js';
import { NotImplementedError, SessionNotFoundError, SessionNotResumableError } from '../lib/errors.js';
import { newSessionId } from '../lib/ids.js';
import { logger } from '../lib/logger.js';
import { assertAllowedDirectory } from '../lib/workspaceRoots.js';
import { resolveProjectRoot } from '../lib/projectRoot.js';
import { initialSessionName, normalizeSessionName } from '../lib/sessionName.js';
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
  /** Extra consumers of agent replies, beyond the event store and callback
   * delivery. The cluster service uses it to route a reply to a message from
   * another session back to that session. */
  private readonly replyListeners = new Set<(reply: ReplyEvent) => void>();
  /** Called once a session reaches `running` (create or resume). The cluster
   * service uses it to brief a session that starts up already in a cluster. */
  private readonly runningListeners = new Set<(record: SessionRecord) => void>();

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
    let resumable = 0;
    for (const record of this.store.load()) {
      // We never re-attach to an orphaned process — the router owns the pty
      // master, so any record left "running" by a previous router process is
      // dead by construction. It may still be *resumable*, which is a
      // different thing: a new process continuing the same conversation.
      if (record.status === 'running' || record.status === 'starting') {
        record.status = 'stopped';
        record.lastError = 'Router restarted; the agent process did not survive.';
      }
      // Recomputed on every boot rather than trusted from the snapshot: the
      // agent's transcript can be deleted between runs, and an offer to resume
      // that always fails is worse than no offer at all.
      record.resumable = this.computeResumable(record);
      if (record.resumable) resumable += 1;
      // Recomputed rather than read from the snapshot: it is a pure function
      // of workDir, so this also backfills sessions created before grouping
      // existed, and it follows the current allowlist rather than the one in
      // force when the session was made.
      record.projectRoot = resolveProjectRoot(record.workDir, this.allowedRoots);
      // Promote a pre-first-class name off the metadata bag, once. Before names
      // were a field, `metadata.name` was the only way to label a session and
      // the rail read it directly — so skipping this would silently blank every
      // name the operator had already set. Deliberately NOT validated: a name
      // that was accepted by an older build must survive an upgrade, and
      // refusing to restore a record is far worse than carrying an odd label.
      if (record.name === undefined) {
        const legacy = record.metadata?.name?.trim();
        if (legacy) record.name = legacy;
      }
      this.records.set(record.id, record);
    }
    logger.info('Session registry restored', { count: this.records.size, resumable });
  }

  /** Whether the owning adapter thinks this record can be relaunched with its
   * conversation intact. False for a live session, and for any adapter that
   * doesn't implement resume at all. */
  private computeResumable(record: SessionRecord): boolean {
    if (record.status === 'running' || record.status === 'starting') return false;
    const adapter = this.adapters[record.agentType];
    return adapter?.canResume?.(record) ?? false;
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

    // Up here with the other input policy, and for the same reason: a name we
    // are going to refuse must not cost the caller a spawned agent first.
    const name = initialSessionName(input.name, input.metadata);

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
      name,
      projectRoot: resolveProjectRoot(input.workDir, this.allowedRoots),
      metadata: input.metadata ?? {},
      adapterInfo: {},
    };
    this.records.set(id, record);
    this.scheduleSave();

    this.beginStart(id, adapter, () => adapter.create(input, id));

    return record;
  }

  /**
   * Relaunches a stopped session with its conversation intact.
   *
   * Deliberately *not* a reattach: the previous OS process is gone. The record
   * keeps its id, workDir and metadata — so webhook senders and callbacks
   * pointed at this session id keep working — but the agent gets a new pid,
   * port and empty terminal scrollback.
   *
   * Mirrors `create`: returns immediately in `starting`, and a failure lands on
   * the record as `status: 'error'` rather than rejecting, so a slow relaunch
   * doesn't hold the HTTP response open. Conditions knowable up front throw
   * synchronously so the caller gets a real status code.
   */
  resume(id: string): SessionRecord {
    const record = this.get(id);
    if (record.status === 'running' || record.status === 'starting') {
      throw new SessionNotResumableError(id, `it is already ${record.status}`);
    }

    const adapter = this.getAdapter(record.agentType);
    if (!adapter.resume) {
      throw new NotImplementedError(`The ${record.agentType} adapter does not support resuming sessions`);
    }

    // Ask the adapter *synchronously* whether this can work at all. Without
    // this the API answered 202 for a session with no recorded conversation id
    // — a relaunch that cannot possibly succeed — and the real reason only
    // appeared on the record seconds later as `status: error`. The caller
    // deserves the 409 up front.
    //
    // `?? true` on purpose, and note it differs from computeResumable's
    // `?? false`: an adapter that can't tell us should not have its resume
    // blocked, but nor should the UI advertise one. Offering needs positive
    // knowledge; refusing needs positive knowledge.
    if (!(adapter.canResume?.(record) ?? true)) {
      throw new SessionNotResumableError(
        id,
        'the agent has no conversation to resume (it was never started with one, or the transcript is gone)',
      );
    }

    // The workDir was validated when the session was created, but the policy
    // may have narrowed since (ROUTER_ALLOWED_ROOTS changed between runs), and
    // a resume is a fresh spawn at a caller-influenced path. Re-check rather
    // than trusting a path that a previous configuration blessed.
    assertAllowedDirectory(record.workDir, this.allowedRoots);

    this.patch(id, { status: 'starting', lastError: undefined, resumable: false });
    this.beginStart(id, adapter, () => adapter.resume!(record));
    return this.get(id);
  }

  /** Runs a spawn in the background, moving the record to running/error when it
   * settles. Shared by create and resume so both get the same
   * deleted-while-starting handling and reply wiring. */
  private beginStart(id: string, adapter: SessionAdapter, launch: () => Promise<AdapterHandle>): void {
    this.pending.set(
      id,
      this.startSession(adapter, launch, id).finally(() => {
        this.pending.delete(id);
      }),
    );
  }

  private async startSession(
    adapter: SessionAdapter,
    launch: () => Promise<AdapterHandle>,
    id: string,
  ): Promise<void> {
    try {
      const handle = await launch();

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
        for (const listener of this.replyListeners) {
          try {
            listener(reply);
          } catch (err) {
            logger.warn('Reply listener threw', { sessionId: id, error: String(err) });
          }
        }
      });
      this.patch(id, { status: 'running', adapterInfo: handle.info });
      const running = this.records.get(id);
      if (running) {
        for (const listener of this.runningListeners) {
          try {
            listener(running);
          } catch (err) {
            logger.warn('Running listener threw', { sessionId: id, error: String(err) });
          }
        }
      }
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

  /**
   * Renames a session, or clears the name when `name` is empty/null.
   *
   * Pure bookkeeping — it never touches the agent process, so unlike almost
   * everything else on this class it is safe at any status. Renaming a stopped
   * or errored session is in fact the common case: you go looking for what went
   * wrong, and labelling it is how you keep track.
   *
   * `get` first, so an unknown id is a 404 before a bad name would be a 400 —
   * the resource not existing is the more fundamental complaint.
   */
  rename(id: string, name: string | null | undefined): SessionRecord {
    const existing = this.get(id);
    const next = normalizeSessionName(name);

    // Drop the legacy alias in the same breath, or CLEARING a name silently
    // fails to stick. `restore` promotes `metadata.name` whenever the record
    // has no name of its own, and an undefined name is not serialised at all —
    // so a cleared name would come back from the metadata bag on the next
    // router restart, and only then. Once a session has been renamed
    // explicitly the field is authoritative, and an alias that survives to
    // contradict it is a second source of truth by another name.
    const metadata = { ...existing.metadata };
    delete metadata.name;

    this.patch(id, { name: next, metadata });
    return this.get(id);
  }

  /** Subscribes to sessions reaching `running`. Returns the unsubscribe. */
  addRunningListener(listener: (record: SessionRecord) => void): () => void {
    this.runningListeners.add(listener);
    return () => this.runningListeners.delete(listener);
  }

  /** Subscribes to every reply from every session. Returns the unsubscribe. */
  addReplyListener(listener: (reply: ReplyEvent) => void): () => void {
    this.replyListeners.add(listener);
    return () => this.replyListeners.delete(listener);
  }

  /**
   * Puts a session in a cluster, or takes it out with `undefined`.
   *
   * Bookkeeping like `rename`, so it works at any status: arranging stopped
   * sessions into a cluster before resuming them is a normal thing to do.
   * Whether the cluster exists is the caller's check (ClusterService), since
   * the registry knows nothing about clusters beyond the id on the record.
   */
  setCluster(id: string, clusterId: string | undefined): SessionRecord {
    this.get(id);
    this.patch(id, { clusterId });
    return this.get(id);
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
