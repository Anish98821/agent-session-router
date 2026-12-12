import type { IncomingMessage } from 'node:http';
import { presentedCredential, secretsMatch, type CredentialSource } from './auth.js';
import {
  hashToken,
  keyIdFromToken,
  mintToken,
  newKeyId,
  publicView,
  TokenStore,
  type ApiKey,
  type KeyScope,
  type PublicApiKey,
} from './tokenStore.js';

/**
 * The single source of truth for "who is this request, and what may it do?".
 *
 * This is a mutable object rather than a captured string for one reason: keys
 * can be created and revoked at runtime. `buildAuthGate` used to close over a
 * `token: string`, and `attachTerminalSocket` captures the gate — so a change
 * would have updated one call site and not the other, which is exactly the
 * drift the two-call-sites rule in CLAUDE.md exists to prevent. Both now read
 * through this object.
 *
 * Precedence is env/flag over stored, and it is not a preference — it is a
 * refusal. If the deployment set ROUTER_AUTH_TOKEN, the UI must not be able to
 * override it, or the router has two sources of truth for its own secret and
 * `cli.ts`'s "flags do not introduce a second config path" property is gone.
 */
export type AuthSource = 'env' | 'stored' | 'none';

/** The outcome of checking a request. `scope` is what the caller may do — and
 * it must be consulted by BOTH the Express gate and the WebSocket upgrade. */
export interface AuthResult {
  ok: boolean;
  scope?: KeyScope;
  keyId?: string;
  /** Cookie means a browser, which is what the PIN lock applies to. */
  source?: CredentialSource;
}

const DENIED: AuthResult = { ok: false };

/**
 * What a scope may reach. ONE function, called from both the Express gate and
 * the WebSocket upgrade.
 *
 * That is the whole point of the feature: a scope enforced only in middleware
 * would leave a webhook-scoped CI key able to open `WS /sessions/:id/terminal`
 * — an interactive shell — which is precisely what handing CI a narrow
 * credential is supposed to prevent. Express middleware does not run for an
 * upgrade, so the upgrade handler must ask this too.
 */
export function scopeAllows(scope: KeyScope, method: string, pathname: string): boolean {
  if (scope === 'admin') return true;
  // webhook: post an event to one session, and nothing else. Not session
  // listing (which enumerates the machine's projects), not the terminal.
  return method === 'POST' && /^\/webhooks\/[^/]+$/.test(pathname);
}

export class AuthPolicy {
  private readonly envToken: string | undefined;
  private readonly store: TokenStore | undefined;

  constructor(envToken: string | undefined, store?: TokenStore) {
    this.envToken = envToken || undefined;
    this.store = store;
  }

  get source(): AuthSource {
    if (this.envToken) return 'env';
    return (this.store?.read().length ?? 0) > 0 ? 'stored' : 'none';
  }

  /** False only before the first key exists: index.ts mints one at startup,
   * and the gate serves nothing off-machine until then. */
  get required(): boolean {
    return this.source !== 'none';
  }

  /** Keys are owned by whoever set ROUTER_AUTH_TOKEN; the router will not
   * silently replace or supplement them. Refusing here is what makes the UI
   * honest rather than offering buttons that would fight the deployment. */
  get canManageKeys(): boolean {
    return this.store !== undefined && !this.envToken;
  }

  listKeys(): PublicApiKey[] {
    if (!this.canManageKeys) return [];
    const primary = this.primaryKeyId();
    return this.store!.read().map((k) => ({ ...publicView(k), primary: k.id === primary }));
  }

  /**
   * Resolves a presented token to a key.
   *
   * Two paths on purpose: a modern `asr_<id>_<secret>` token is an O(1) lookup,
   * while a token migrated from the single-token format carries no id and has
   * to be found by scan. Dropping the second path would lock the operator out
   * of their own router on upgrade.
   */
  private resolve(presented: string): AuthResult {
    if (this.envToken) {
      return secretsMatch(presented, this.envToken) ? { ok: true, scope: 'admin' } : DENIED;
    }

    const keys = this.store?.read() ?? [];
    if (keys.length === 0) return DENIED;
    const digest = hashToken(presented);

    const id = keyIdFromToken(presented);
    const candidates: ApiKey[] = id
      ? keys.filter((k) => k.id === id)
      : keys.filter((k) => k.legacy);

    for (const key of candidates) {
      if (secretsMatch(digest, key.hash)) {
        this.store?.touch(key.id);
        return { ok: true, scope: key.scope, keyId: key.id };
      }
    }
    return DENIED;
  }

  verify(presented: string): boolean {
    return this.resolve(presented).ok;
  }

  /** THE check. Called from the Express middleware and, separately, from the
   * WebSocket upgrade handler — which Express middleware never runs for. */
  authenticate(req: Pick<IncomingMessage, 'headers'>): AuthResult {
    const presented = presentedCredential(req);
    // Auth off: everything is permitted, including the terminal. Matches the
    // REST surface rather than being a special case. The source is still
    // reported, because a PIN can be set with no keys configured and the lock
    // must still apply to the browser.
    if (!this.required) return { ok: true, scope: 'admin', source: presented?.source ?? 'cookie' };
    if (presented === undefined) return DENIED;
    return { ...this.resolve(presented.value), source: presented.source };
  }

  /** Back-compat shorthand for "is this request allowed in at all". Scope is
   * still the caller's problem — see `AuthGate.allows`. */
  authenticates(req: Pick<IncomingMessage, 'headers'>): boolean {
    return this.authenticate(req).ok;
  }

  /**
   * Mints a key and hands back the plaintext for its one and only display.
   * Nothing stores it.
   */
  createKey(
    name: string,
    scope: KeyScope,
    options: { primary?: boolean } = {},
  ): { token: string; key: PublicApiKey } {
    if (!this.canManageKeys) {
      throw new Error('Keys are set by ROUTER_AUTH_TOKEN and cannot be managed here');
    }
    const keys = this.store!.read();
    let id = newKeyId();
    while (keys.some((k) => k.id === id)) id = newKeyId();

    const token = mintToken(id);
    const key: ApiKey = {
      id,
      name: name.trim() || 'Unnamed key',
      scope,
      hash: hashToken(token),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      ...(options.primary ? { primary: true } : {}),
    };
    this.store!.write([...keys, key]);
    return { token, key: publicView(key) };
  }

  /** The main key's id. Explicitly flagged by `asr init`; for a setup made
   * before the flag existed, the oldest admin key. */
  primaryKeyId(): string | undefined {
    const keys = this.store?.read() ?? [];
    const flagged = keys.find((k) => k.primary);
    if (flagged) return flagged.id;
    return keys
      .filter((k) => k.scope === 'admin')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]?.id;
  }

  /**
   * Gives a key a new value, keeping its id, name and scope. The old value
   * stops working at once. Returns the new plaintext for its one display, or
   * undefined if there is no such key.
   */
  rotateKey(id: string): { token: string; key: PublicApiKey } | undefined {
    if (!this.canManageKeys) {
      throw new Error('Keys are set by ROUTER_AUTH_TOKEN and cannot be managed here');
    }
    const keys = this.store!.read();
    const index = keys.findIndex((k) => k.id === id);
    if (index === -1) return undefined;
    const token = mintToken(id);
    const { legacy: _legacy, ...rest } = keys[index];
    const key: ApiKey = { ...rest, hash: hashToken(token) };
    const next = [...keys];
    next[index] = key;
    this.store!.write(next);
    return { token, key: publicView(key) };
  }

  /** Whether revoking this key would leave no way back in. The last admin key
   * is refused so auth can never become unmanageable without hand-editing
   * auth.json; turning auth off entirely stays a separate, explicit action. */
  isLastAdminKey(id: string): boolean {
    const keys = this.store?.read() ?? [];
    const admins = keys.filter((k) => k.scope === 'admin');
    return admins.length === 1 && admins[0].id === id;
  }

  revokeKey(id: string): boolean {
    if (!this.canManageKeys) {
      throw new Error('Keys are set by ROUTER_AUTH_TOKEN and cannot be managed here');
    }
    const keys = this.store!.read();
    const remaining = keys.filter((k) => k.id !== id);
    if (remaining.length === keys.length) return false;
    this.store!.write(remaining);
    return true;
  }
}

/** Builds the policy for a dataDir. Exported separately so `index.ts` can ask
 * whether auth is configured *before* deciding to refuse a non-loopback bind,
 * and then hand the very same instance to `buildServer` — two policies reading
 * the same file would be two sources of truth again. */
export function resolveAuthPolicy(envToken: string | undefined, dataDir: string): AuthPolicy {
  return new AuthPolicy(envToken, new TokenStore(dataDir));
}
