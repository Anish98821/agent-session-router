import fs from 'node:fs';
import path from 'node:path';
import type { SessionRecord } from '../types.js';
import { logger } from '../lib/logger.js';

export class PersistenceStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'sessions.json');
  }

  load(): SessionRecord[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as SessionRecord[];
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      logger.warn('Failed to load session snapshot, starting empty', { error: String(err) });
      return [];
    }
  }

  save(records: SessionRecord[]): void {
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(records, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }
}
