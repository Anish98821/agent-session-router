import type { IncomingMessage } from 'node:http';
import { credentialFrom, secretsMatch } from './auth.js';
import { hashToken, mintToken, TokenStore } from './tokenStore.js';

/**
 * The single source of truth for "is this request the operator?".
 *
 * This exists as a mutable object rather than a captured string for one
 * reason: the token can now be rotated at runtime. `buildAuthGate` used to
 * close over a `token: string`, and `attachTerminalSocket` captures the gate —
 * so a rotation would have updated one call site and not the other, which is
 * exactly the drift the two-call-sites rule in CLAUDE.md exists to prevent.
 * Both now read through this object, so a rotation is visible to both the
 * instant it happens, with no re-wiring.
 *
 * Precedence is env/flag over stored, and it is not a preference — it is a
 * refusal. If the deployment set ROUTER_AUTH_TOKEN, the UI must not be able to
 * override it, or the router has two sources of truth for its own secret and
 * `cli.ts`'s "flags do not introduce a second config path" property is gone.
 */
export type AuthSource = 'env' | 'stored' | 'none';

export class AuthPolicy {
  private readonly envToken: string | undefined;
  private readonly store: TokenStore | undefined;

  constructor(envToken: string | undefined, store?: TokenStore) {
    this.envToken = envToken || undefined;
    this.store = store;
  }

  get source(): AuthSource {
    if (this.envToken) return 'env';
    return this.store?.read() ? 'stored' : 'none';
  }

  /** False means auth is off entirely — see the loopback refusal in index.ts,
   * which is what keeps that from being an exposure. */
  get required(): boolean {
    return this.source !== 'none';
  }

  get createdAt(): string | undefined {
    return this.envToken ? undefined : this.store?.read()?.createdAt;
  }

  /** An env-provided token is owned by whoever set it; the router will not
   * silently replace it. Refusing here is what makes the UI honest rather than
   * offering a button that would fight the deployment. */
  get canRotate(): boolean {
    return this.store !== undefined && !this.envToken;
  }

  verify(presented: string): boolean {
    if (this.envToken) return secretsMatch(presented, this.envToken);
    // Read through to the store on every check rather than caching: a rotation
    // must be effective immediately, on BOTH call sites. Caching this is the
    // regression `authToken.test.ts` exists to catch — verified to fail it.
    const stored = this.store?.read();
    if (!stored) return false;
    // Both sides are equal-length hex, and secretsMatch is constant-time.
    return secretsMatch(hashToken(presented), stored.hash);
  }

  /** THE check. Called from the Express middleware and, separately, from the
   * WebSocket upgrade handler — which Express middleware never runs for. */
  authenticates(req: Pick<IncomingMessage, 'headers'>): boolean {
    if (!this.required) return true;
    const presented = credentialFrom(req);
    return presented !== undefined && this.verify(presented);
  }

  /**
   * Mints a new token and makes it effective immediately, invalidating the
   * previous one everywhere. Returns the plaintext for its one and only
   * display — nothing stores it.
   */
  rotate(): { token: string; createdAt: string } {
    if (!this.canRotate) {
      throw new Error('The operator token is set by ROUTER_AUTH_TOKEN and cannot be rotated here');
    }
    const token = mintToken();
    const record = this.store!.write(token);
    return { token, createdAt: record.createdAt };
  }

  /** Turns auth off. The caller is responsible for refusing this when the
   * router is reachable off-machine. */
  disable(): void {
    if (!this.canRotate) {
      throw new Error('The operator token is set by ROUTER_AUTH_TOKEN and cannot be removed here');
    }
    this.store!.clear();
  }
}

/** Builds the policy for a dataDir. Exported separately so `index.ts` can ask
 * whether a token exists *before* deciding to refuse a non-loopback bind, and
 * then hand the very same instance to `buildServer` — two policies reading the
 * same file would be two sources of truth again. */
export function resolveAuthPolicy(envToken: string | undefined, dataDir: string): AuthPolicy {
  return new AuthPolicy(envToken, new TokenStore(dataDir));
}
