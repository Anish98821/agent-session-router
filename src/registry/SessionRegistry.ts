import type { AdapterHandle, SessionAdapter } from '../adapters/SessionAdapter.js';
import { deliverReply } from '../delivery/callbackClient.js';
import type { EventStore } from '../delivery/eventStore.js';
import { SessionNotFoundError } from '../lib/errors.js';
import { newSessionId } from '../lib/ids.js';
import { logger } from '../lib/logger.js';
import type { CreateSessionInput, ReplyEvent, SessionRecord, SessionStatus } from '../types.js';
import { PersistenceStore } from './persistence.js';

export interface RegistryListFilter {
  agentType?: SessionRecord['agentType'];
  status?: SessionStatus;
}

export class SessionRegistry {
  private readonly records = new Map<string, SessionRecord>();
  private readonly handles = new Map<string, AdapterHandle>();
  private readonly store: PersistenceStore;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly adapters: Record<string, SessionAdapter>,
    dataDir: string,
    private readonly eventStore: EventStore,
  ) {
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

  async create(input: CreateSessionInput): Promise<SessionRecord> {
    const id = newSessionId();
    const now = new Date().toISOString();
    let record: SessionRecord = {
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

    try {
      const adapter = this.getAdapter(input.agentType);
      const handle = await adapter.create(input, id);
      this.handles.set(id, handle);
      adapter.onReply(handle, (reply: ReplyEvent) => {
        this.eventStore.recordReply(reply);
        void deliverReply(reply);
      });
      record = { ...record, status: 'running', adapterInfo: handle.info, updatedAt: new Date().toISOString() };
      this.records.set(id, record);
      this.scheduleSave();
      return record;
    } catch (err) {
      record = {
        ...record,
        status: 'error',
        lastError: err instanceof Error ? err.message : String(err),
        updatedAt: new Date().toISOString(),
      };
      this.records.set(id, record);
      this.scheduleSave();
      throw err;
    }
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
