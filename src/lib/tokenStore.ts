import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logger.js';

/**
 * At-rest storage for an operator token the UI generated, as a **hash**.
 *
 * The plaintext is returned exactly once, by `rotate()`, and is never written
 * anywhere or sent to a client again. That is why there is no "show me the
 * current token" call: there is nothing to show.
 *
 * A plain SHA-256 is deliberate rather than a slow KDF. The only tokens that
 * ever reach this file are the 32 random bytes `mintToken()` produces — there
 * is no user-chosen password to dictionary-attack, so key stretching would buy
 * nothing. Keep it that way: if this ever accepts an operator-supplied string,
 * this comment stops being true and the hash needs to change with it.
 */

export interface StoredToken {
  /** Hex SHA-256 of the token. */
  hash: string;
  algo: 'sha256';
  createdAt: string;
}

/** 32 bytes, base64url — URL-safe, header-safe, cookie-safe with no escaping. */
export function mintToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf-8').digest('hex');
}

export class TokenStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'auth.json');
  }

  read(): StoredToken | undefined {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as StoredToken;
      // A truncated or hand-edited file must not half-enable auth: either there
      // is a usable hash or there is no stored token at all.
      if (typeof parsed?.hash !== 'string' || parsed.algo !== 'sha256') return undefined;
      return parsed;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn('Ignoring unreadable auth.json', { error: String(err) });
      }
      return undefined;
    }
  }

  /** Writes the hash and hands back the plaintext for its single display. */
  write(token: string): StoredToken {
    const record: StoredToken = {
      hash: hashToken(token),
      algo: 'sha256',
      createdAt: new Date().toISOString(),
    };
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    // 0o600 on the temp file, not after the rename: a chmod afterwards leaves a
    // window where the hash is world-readable. No-op on win32, which has no
    // POSIX mode — there the dataDir's own ACL is the protection.
    fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
    return record;
  }

  clear(): void {
    try {
      fs.unlinkSync(this.filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
}
