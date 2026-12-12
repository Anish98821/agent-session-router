import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logger.js';

/**
 * At-rest storage for the operator's API keys, as **hashes**.
 *
 * A plaintext token is returned exactly once, by `mintToken()`'s caller, and is
 * never written anywhere or sent to a client again. That is why there is no
 * "show me this key" call: there is nothing to show.
 *
 * A plain SHA-256 is deliberate rather than a slow KDF. The only tokens that
 * ever reach this file are the 32 random bytes `mintToken()` produces — there
 * is no user-chosen password to dictionary-attack, so key stretching would buy
 * nothing. Keep it that way: if this ever accepts an operator-supplied string,
 * this comment stops being true and the hash needs to change with it.
 */

/** `admin` is everything. `webhook` can post events and nothing else — that
 * separation is the point of the feature: a CI sender's credential should not
 * also be a shell. */
export type KeyScope = 'admin' | 'webhook';

export const KEY_SCOPES: KeyScope[] = ['admin', 'webhook'];

export interface ApiKey {
  id: string;
  name: string;
  scope: KeyScope;
  /** Hex SHA-256 of the whole token string. */
  hash: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** A key migrated from the single-token format, which has no id embedded in
   * the token itself. Verified by scan rather than lookup. */
  legacy?: boolean;
  /** The main key: the one `asr init` creates. It can be rotated but never
   * revoked, so the router always keeps a way in. */
  primary?: boolean;
}

/** What the API is allowed to hand back: everything except the hash. */
export type PublicApiKey = Omit<ApiKey, 'hash' | 'legacy'>;

export function publicView(key: ApiKey): PublicApiKey {
  const { hash: _hash, legacy: _legacy, ...rest } = key;
  return rest;
}

interface KeyFileV2 {
  version: 2;
  keys: ApiKey[];
}

/** The shape 0050 shipped: a single token, no id, no scope. */
interface KeyFileV1 {
  hash: string;
  algo: 'sha256';
  createdAt: string;
}

const TOKEN_PREFIX = 'asr_';

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf-8').digest('hex');
}

export function newKeyId(): string {
  return crypto.randomBytes(4).toString('hex');
}

/** `asr_<keyid>_<secret>`. The id is not decoration: it turns verification into
 * a lookup instead of a comparison against every stored key, and gives the UI a
 * non-secret handle for the row. */
export function mintToken(keyId: string): string {
  return `${TOKEN_PREFIX}${keyId}_${crypto.randomBytes(32).toString('base64url')}`;
}

/**
 * Pulls the key id out of a presented token.
 *
 * Parsed with indexOf rather than `split('_')` **on purpose**: the base64url
 * secret can itself contain underscores, so splitting would produce more than
 * three parts and silently mis-parse a perfectly valid token.
 */
export function keyIdFromToken(token: string): string | undefined {
  if (!token.startsWith(TOKEN_PREFIX)) return undefined;
  const rest = token.slice(TOKEN_PREFIX.length);
  const sep = rest.indexOf('_');
  if (sep <= 0 || sep === rest.length - 1) return undefined;
  return rest.slice(0, sep);
}

export class TokenStore {
  private readonly filePath: string;
  /** Last-used timestamps are held here and flushed on a timer. Writing them
   * through on every request would put a disk write on the webui's 3s poll
   * loop, for a field nothing reads in real time. */
  private readonly pendingUse = new Map<string, string>();
  private lastFlush = 0;
  /** Parsed keys, reused until auth.json changes on disk. Checked with one
   * stat per read, so another process (`asr keys`, `asr init`) editing the
   * file is still picked up on the next request, without re-reading and
   * re-parsing the file every time. */
  private cache: { stamp: string; keys: ApiKey[] } | undefined;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'auth.json');
  }

  /** Identifies one version of the file. ino changes on every atomic rename
   * (how `write` replaces it), so even a same-size rewrite within one mtime
   * tick is noticed. */
  private stamp(): string | undefined {
    try {
      const st = fs.statSync(this.filePath, { bigint: true });
      return `${st.ino}:${st.size}:${st.mtimeNs}`;
    } catch {
      return undefined;
    }
  }

  read(): ApiKey[] {
    const stamp = this.stamp();
    let keys: ApiKey[];
    if (stamp === undefined) {
      this.cache = undefined;
      return [];
    } else if (this.cache?.stamp === stamp) {
      keys = this.cache.keys;
    } else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          logger.warn('Ignoring unreadable auth.json', { error: String(err) });
        }
        return [];
      }
      keys = this.materialise(parsed);
      this.cache = { stamp, keys };
    }

    // Apply anything the flush timer has not written yet, so a read in the same
    // process never reports a staler lastUsedAt than it already knows about.
    // Fresh objects every time, so no caller can mutate the cache.
    return keys.map((key) => ({ ...key, lastUsedAt: this.pendingUse.get(key.id) ?? key.lastUsedAt }));
  }

  /**
   * Accepts both file versions.
   *
   * The v1 upgrade path matters more than it looks: v1 tokens carry no embedded
   * id, so a migration that dropped them would silently lock the operator out
   * of their own router on a routine `npm update`. The old token keeps working,
   * flagged `legacy` so verification knows to scan for it.
   */
  private materialise(parsed: unknown): ApiKey[] {
    if (parsed && typeof parsed === 'object' && 'keys' in parsed) {
      const file = parsed as KeyFileV2;
      if (!Array.isArray(file.keys)) return [];
      return file.keys.filter(
        (k) => typeof k?.hash === 'string' && typeof k?.id === 'string' && KEY_SCOPES.includes(k.scope),
      );
    }

    const v1 = parsed as KeyFileV1 | null;
    if (v1 && typeof v1.hash === 'string' && v1.algo === 'sha256') {
      return [
        {
          id: 'legacy',
          name: 'Existing token',
          scope: 'admin',
          hash: v1.hash,
          createdAt: v1.createdAt,
          lastUsedAt: null,
          legacy: true,
        },
      ];
    }

    // Truncated or hand-edited: no keys at all rather than half-enabled auth,
    // which would be a router that rejects every credential with no way to fix
    // it from the UI.
    return [];
  }

  write(keys: ApiKey[]): void {
    const file: KeyFileV2 = { version: 2, keys };
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    // 0o600 on the temp file, not after the rename: a chmod afterwards leaves a
    // window where the hashes are world-readable. No-op on win32, which has no
    // POSIX mode — there the dataDir's own ACL is the protection.
    fs.writeFileSync(tmpPath, JSON.stringify(file, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
    for (const key of keys) this.pendingUse.delete(key.id);
    // Our own write: refresh the cache now rather than re-parse on next read.
    const stamp = this.stamp();
    this.cache = stamp ? { stamp, keys: keys.map((k) => ({ ...k })) } : undefined;
  }

  /** Records use in memory; writes through at most once a minute. */
  touch(keyId: string, now = Date.now(), intervalMs = 60_000): void {
    this.pendingUse.set(keyId, new Date(now).toISOString());
    if (now - this.lastFlush < intervalMs) return;
    this.lastFlush = now;
    this.flush();
  }

  flush(): void {
    if (this.pendingUse.size === 0) return;
    const keys = this.read();
    if (keys.length > 0) this.write(keys);
    this.pendingUse.clear();
  }

  clear(): void {
    this.pendingUse.clear();
    try {
      fs.unlinkSync(this.filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
}
