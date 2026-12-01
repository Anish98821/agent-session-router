import fs from 'node:fs';
import path from 'node:path';
import type { Cluster } from '../types.js';
import { logger } from '../lib/logger.js';

/**
 * Persists cluster definitions (id, name, createdAt) to `clusters.json` in the
 * dataDir.
 *
 * Membership is NOT stored here: it lives on each session record as
 * `clusterId`, so there is exactly one place that says which cluster a session
 * is in and a deleted session cannot linger as a phantom member.
 *
 * No lock of its own — the dataDir is already locked by PersistenceStore, which
 * the registry constructs first.
 */
export class ClusterStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'clusters.json');
  }

  load(): Cluster[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (c): c is Cluster =>
          typeof c?.id === 'string' && typeof c?.name === 'string' && typeof c?.createdAt === 'string',
      );
    } catch (err) {
      logger.warn('Failed to load clusters, starting with none', { error: String(err) });
      return [];
    }
  }

  save(clusters: Cluster[]): void {
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(clusters, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }
}
