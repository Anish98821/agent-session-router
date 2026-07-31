import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logger.js';

/**
 * A 6-digit PIN over the web UI, as a **second factor on top of an admin key**
 * — never a replacement for one.
 *
 * Six digits is 10^6 combinations. Against a single source and the 10/min
 * failure limiter that averages ~35 days, but a 1,000-host botnet gets 10,000
 * attempts a minute and averages **under an hour**. So the PIN is never the
 * only thing between the internet and this router: `index.ts` still refuses to
 * start on a non-loopback bind without a real key, and this module deliberately
 * offers nothing that would satisfy that check.
 *
 * What it *is* good for is the thing a bearer token cannot do: a key sits in a
 * cookie forever, so anyone with your unlocked laptop has your router. This
 * re-locks on idle.
 */

/** scrypt, NOT sha256.
 *
 * `tokenStore.ts` hashes API keys with a plain SHA-256, which is correct there
 * because the input is always 32 random bytes we minted — there is nothing to
 * guess. That reasoning explicitly expires for an operator-chosen secret, and a
 * PIN is the case it was expiring for: a 10^6 search space falls to a GPU in
 * microseconds offline if this file ever leaks. These parameters cost ~100ms
 * per verification, which also throttles online guessing for free. */
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };

const PIN_PATTERN = /^\d{6}$/;

/** Rolling idle window. Chosen with the user: unlocked while you are active,
 * re-locks after 30 minutes of nothing. */
export const IDLE_MS = 30 * 60 * 1000;

/** Re-issuing the cookie on literally every request would put a Set-Cookie on
 * every response; refreshing only once it is this old keeps it quiet while
 * still being a rolling window. */
const REFRESH_AFTER_MS = 5 * 60 * 1000;

const MAX_ATTEMPTS = 5;
const BACKOFF_CAP_MS = 15 * 60 * 1000;

interface PinFile {
  salt: string;
  hash: string;
  /** HMAC key for unlock cookies. Rotated whenever the PIN changes, which is
   * what makes a PIN change invalidate every existing unlock. */
  unlockSecret: string;
  updatedAt: string;
}

export interface UnlockState {
  /** Whether a PIN is configured at all. */
  required: boolean;
  /** Whether this particular request is currently unlocked. */
  unlocked: boolean;
  /** Seconds until another attempt is accepted, when locked out. */
  retryAfterSeconds?: number;
}

function hashPin(pin: string, salt: Buffer): string {
  return crypto.scryptSync(pin, salt, SCRYPT.keylen, SCRYPT).toString('hex');
}

export class PinLock {
  private readonly filePath: string;
  /** Failed attempts, GLOBAL rather than per-IP.
   *
   * Per-IP is exactly what a distributed attack defeats, and the whole reason a
   * 6-digit secret is otherwise indefensible on a public port. A global counter
   * is normally too brutal — one attacker could lock the operator out — except
   * that a valid admin BEARER key clears it (see `clearLockout`), so the token
   * is always the recovery path.
   *
   * In memory, so a restart resets it. Acceptable: an attacker cannot restart
   * the router. Documented rather than hidden. */
  private failures = 0;
  private lockedUntil = 0;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'pin.json');
  }

  private read(): PinFile | undefined {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as PinFile;
      if (typeof parsed?.hash !== 'string' || typeof parsed?.salt !== 'string') return undefined;
      if (typeof parsed?.unlockSecret !== 'string') return undefined;
      return parsed;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn('Ignoring unreadable pin.json', { error: String(err) });
      }
      return undefined;
    }
  }

  get required(): boolean {
    return this.read() !== undefined;
  }

  get updatedAt(): string | undefined {
    return this.read()?.updatedAt;
  }

  /** Sets or replaces the PIN.
   *
   * Rotating `unlockSecret` here is deliberate: changing the PIN must invalidate
   * every unlock already in the wild, or a compromised session survives the
   * response to it. */
  set(pin: string): void {
    if (!PIN_PATTERN.test(pin)) {
      throw new Error('PIN must be exactly 6 digits');
    }
    const salt = crypto.randomBytes(16);
    const file: PinFile = {
      salt: salt.toString('hex'),
      hash: hashPin(pin, salt),
      unlockSecret: crypto.randomBytes(32).toString('hex'),
      updatedAt: new Date().toISOString(),
    };
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(file, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
    this.clearLockout();
  }

  clear(): void {
    this.clearLockout();
    try {
      fs.unlinkSync(this.filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  /** Cleared by a valid admin bearer key, which is what makes the harsh global
   * lockout above safe to have. */
  clearLockout(): void {
    this.failures = 0;
    this.lockedUntil = 0;
  }

  get lockedOut(): boolean {
    return Date.now() < this.lockedUntil;
  }

  get retryAfterSeconds(): number {
    return Math.max(1, Math.ceil((this.lockedUntil - Date.now()) / 1000));
  }

  /**
   * Checks a PIN and, on success, returns a signed unlock cookie value.
   * Returns undefined on failure — the caller decides the status code.
   */
  unlock(pin: string): string | undefined {
    if (this.lockedOut) return undefined;
    const file = this.read();
    if (!file) return undefined;

    const expected = Buffer.from(file.hash, 'hex');
    const actual = Buffer.from(hashPin(pin, Buffer.from(file.salt, 'hex')), 'hex');
    if (expected.length === actual.length && crypto.timingSafeEqual(expected, actual)) {
      this.clearLockout();
      return this.mintCookie(file, Date.now());
    }

    this.failures += 1;
    if (this.failures >= MAX_ATTEMPTS) {
      // Exponential from the first offence past the threshold: 1s, 2s, 4s…
      const step = this.failures - MAX_ATTEMPTS;
      const delay = Math.min(1000 * 2 ** step, BACKOFF_CAP_MS);
      this.lockedUntil = Date.now() + delay;
    }
    return undefined;
  }

  private mintCookie(file: PinFile, issuedAt: number): string {
    const payload = Buffer.from(JSON.stringify({ iat: issuedAt })).toString('base64url');
    const mac = crypto
      .createHmac('sha256', Buffer.from(file.unlockSecret, 'hex'))
      .update(payload)
      .digest('base64url');
    return `${payload}.${mac}`;
  }

  /**
   * Validates an unlock cookie and reports whether it should be refreshed.
   *
   * Stateless — the expiry rides in the signed payload — which is exactly why
   * an unlock survives a router restart without anything being persisted per
   * session.
   */
  check(cookie: string | undefined, now = Date.now()): { unlocked: boolean; refresh?: string } {
    const file = this.read();
    if (!file) return { unlocked: true }; // No PIN configured: nothing to lock.
    if (!cookie) return { unlocked: false };

    const [payload, mac] = cookie.split('.');
    if (!payload || !mac) return { unlocked: false };

    const expectedMac = crypto
      .createHmac('sha256', Buffer.from(file.unlockSecret, 'hex'))
      .update(payload)
      .digest('base64url');
    // Length check first: timingSafeEqual throws on a mismatch, and a forged
    // cookie is fully attacker-controlled.
    if (mac.length !== expectedMac.length) return { unlocked: false };
    if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expectedMac))) {
      return { unlocked: false };
    }

    let issuedAt: number;
    try {
      issuedAt = (JSON.parse(Buffer.from(payload, 'base64url').toString()) as { iat: number }).iat;
    } catch {
      return { unlocked: false };
    }
    if (typeof issuedAt !== 'number' || now - issuedAt > IDLE_MS) return { unlocked: false };

    // Rolling: push the window forward, but only once the cookie has some age,
    // so this is not a Set-Cookie on every single response.
    const refresh = now - issuedAt > REFRESH_AFTER_MS ? this.mintCookie(file, now) : undefined;
    return { unlocked: true, refresh };
  }
}
