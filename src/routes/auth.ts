import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import express, { Router } from 'express';
import { AUTH_COOKIE, AuthFailureLimiter, sourceKey } from '../lib/auth.js';
import { scopeAllows, type AuthPolicy } from '../lib/authPolicy.js';
import { KEY_SCOPES, type KeyScope } from '../lib/tokenStore.js';
import { isLoopbackHost } from '../lib/net.js';
import { logger } from '../lib/logger.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by the auth gate once a request is authenticated. */
      authScope?: KeyScope;
      authKeyId?: string;
    }
  }
}

/** Paths reachable without a credential.
 *
 * Kept as small as it possibly can be:
 *  - /health so a tunnel or uptime probe does not need the secret; it returns
 *    `{ok:true}` and nothing else.
 *  - /login and /logout, or there is no way to obtain the cookie.
 *
 * `/internal/*` is NOT listed here. It is skipped by this middleware because it
 * carries its own, stronger credential — a per-session channel token checked by
 * the adapter — rather than the operator secret. See the note in server.ts.
 */
const PUBLIC_PATHS = new Set(['/health', '/login', '/logout', '/auth/status']);

/** Deliberately NOT public: these manage the credentials themselves, so once
 * any key exists the middleware must demand one like any other route. With no
 * key configured the middleware short-circuits on `!policy.required` and
 * `POST /auth/keys` is reachable — that is the bootstrap, and
 * `assertBootstrapAllowed` below is what keeps it from being a hole. */
const KEYS_PATH = '/auth/keys';
const TOKEN_PATH = '/auth/token';

function isPublic(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || pathname.startsWith('/internal/');
}

/** Secure only over TLS: a Secure cookie is dropped by the browser on plain
 * http, which would make loopback development silently unable to log in. */
function cookieOptions(req: Request) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
  const secure = req.protocol === 'https' || forwardedProto === 'https';
  return {
    httpOnly: true,
    // Lax, not None: without it any web page could drive this router
    // cross-origin using the operator's cookie.
    sameSite: 'lax' as const,
    secure,
    path: '/',
    maxAge: 30 * 24 * 60 * 60 * 1000,
  };
}

const LOGIN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>agent-session-router — sign in</title>
<style>
  :root { color-scheme: dark light; }
  body { min-height:100dvh; margin:0; display:grid; place-items:center;
         font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;
         background:#0b0c0e; color:#e7e9ea; padding:1rem; }
  @media (prefers-color-scheme: light) { body { background:#fafafa; color:#16181a; } }
  form { width:min(22rem,100%); display:grid; gap:.75rem; }
  h1 { font-size:.75rem; letter-spacing:.12em; text-transform:uppercase; opacity:.6; margin:0; font-weight:500; }
  input,button { font:inherit; padding:.6rem .7rem; border-radius:.4rem;
                 border:1px solid color-mix(in srgb, currentColor 22%, transparent);
                 background:transparent; color:inherit; }
  button { background:currentColor; border-color:currentColor; cursor:pointer; }
  button span { filter:invert(1); }
  p { margin:0; min-height:1.2em; font-size:.8rem; color:#f87171; }
</style></head>
<body><form method="POST" action="/login">
  <h1>agent-session-router</h1>
  <input type="password" name="token" placeholder="access token" autofocus
         autocomplete="current-password" aria-label="Access token">
  <button type="submit"><span>Sign in</span></button>
  <p>__ERROR__</p>
</form></body></html>`;

function loginPage(error = ''): string {
  return LOGIN_PAGE.replace('__ERROR__', error);
}

export interface AuthGate {
  middleware: RequestHandler;
  router: Router;
  /** The same check the Express stack uses, exposed for the WebSocket upgrade
   * handler — one implementation, two call sites, so they cannot drift.
   *
   * Returns a *reason*, not a boolean, because "authenticated but the wrong
   * scope" and "not authenticated" are different answers: the first is a 403
   * and the second a 401, and collapsing them would tell a CI operator holding
   * a webhook key that their token is invalid when it is merely narrow. */
  allows: (req: IncomingMessage, method?: string, pathname?: string) => AuthDecision;
}

export type AuthDecision = 'ok' | 'unauthenticated' | 'forbidden';

/**
 * Guards the one moment this API can be called without a credential: minting
 * the *first* token, when none is configured.
 *
 * It is not a hole today — reaching the UI unauthenticated already requires
 * being on this machine, because index.ts exits 1 on a non-loopback bind with
 * no token, and anything on this machine can already spawn an agent with Bash.
 * But that is a property of a check in a different file. Asserting it here
 * means the bootstrap stays closed even if that one is ever relaxed.
 */
function assertBootstrapAllowed(req: Request, res: Response): boolean {
  const remote = req.socket.remoteAddress ?? '';
  if (isLoopbackHost(remote)) return true;
  logger.warn('Refused off-machine attempt to mint the first operator token', { source: remote });
  res.status(403).json({
    error:
      'The first operator token can only be created from this machine. ' +
      'Set ROUTER_AUTH_TOKEN / --auth-token instead.',
  });
  return false;
}

export function buildAuthGate(policy: AuthPolicy, bindHost = '127.0.0.1'): AuthGate {
  const limiter = new AuthFailureLimiter();

  const middleware: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    if (!policy.required || isPublic(req.path)) return next();

    const key = sourceKey(req);
    if (limiter.isBlocked(key)) {
      res.setHeader('Retry-After', String(limiter.retryAfterSeconds(key)));
      res.status(429).json({ error: 'Too many failed authentication attempts' });
      return;
    }

    const result = policy.authenticate(req);
    if (result.ok) {
      limiter.recordSuccess(key);
      // Scope is checked here rather than per-route so a new route is covered
      // by default. A route that needs to be reachable by a narrow key has to
      // say so in `scopeAllows`, which is the safe direction to be wrong in.
      if (!scopeAllows(result.scope ?? 'admin', req.method, req.path)) {
        res.status(403).json({
          error: `This key is scoped to ${result.scope} and cannot access ${req.method} ${req.path}`,
        });
        return;
      }
      req.authScope = result.scope;
      req.authKeyId = result.keyId;
      return next();
    }

    limiter.recordFailure(key);
    // A browser navigating to the app should land on the login form; an API
    // client should get a status it can act on, not HTML.
    if (req.method === 'GET' && (req.headers.accept ?? '').includes('text/html')) {
      res.status(401).type('html').send(loginPage());
      return;
    }
    res.status(401).json({ error: 'Authentication required' });
  };

  const router = Router();
  // The login page posts a normal form; nothing else in this API is
  // form-encoded, so the parser is scoped here rather than mounted globally.
  router.use('/login', express.urlencoded({ extended: false, limit: '4kb' }));

  // Whether auth is configured at all — not a secret (an unauthenticated 401
  // already reveals it), and the web UI needs it to decide whether a "Sign
  // out" control would be a dead button. `source`/`canRotate` are the same
  // kind of fact: they say which control the settings pane may offer, and a
  // rotate button that always 409s is worse than no button.
  router.get('/auth/status', (_req, res) =>
    res.json({
      required: policy.required,
      source: policy.source,
      canManageKeys: policy.canManageKeys,
    }),
  );

  const envManaged = (res: Response): boolean => {
    if (policy.canManageKeys) return false;
    res.status(409).json({
      error:
        'Access is controlled by ROUTER_AUTH_TOKEN / --auth-token. ' +
        'Change it where it is configured, or unset it to manage keys here.',
    });
    return true;
  };

  /** The keys, never their hashes. `currentKeyId` is what lets the UI mark the
   * row the caller is using — revoking that one signs them out, and a table
   * that doesn't say which is which invites exactly that mistake. */
  router.get(KEYS_PATH, (req, res) => {
    if (envManaged(res)) return;
    res.json({ keys: policy.listKeys(), currentKeyId: req.authKeyId ?? null });
  });

  /** Create a key. Also the bootstrap: with no auth configured this is
   * reachable because the middleware short-circuits, which is why it is
   * loopback-gated. */
  router.post(KEYS_PATH, (req, res) => {
    if (envManaged(res)) return;
    if (!policy.required && !assertBootstrapAllowed(req, res)) return;

    const body = (req.body ?? {}) as { name?: unknown; scope?: unknown };
    const name = typeof body.name === 'string' ? body.name.slice(0, 80) : '';
    const scope = body.scope as KeyScope;
    if (!KEY_SCOPES.includes(scope)) {
      res.status(400).json({ error: `scope must be one of ${KEY_SCOPES.join(', ')}` });
      return;
    }

    const bootstrapping = !policy.required;
    const { token, key } = policy.createKey(name, scope);

    // Only when creating the FIRST key from a browser with no credential yet:
    // otherwise an admin creating a narrow webhook key would have their own
    // session silently downgraded to that key's scope.
    if (bootstrapping) res.cookie(AUTH_COOKIE, token, cookieOptions(req));

    logger.info('API key created', { name: key.name, scope: key.scope, id: key.id });
    // The only time the plaintext leaves the server. Nothing stores it.
    res.status(201).json({ token, key });
  });

  router.delete(`${KEYS_PATH}/:id`, (req, res) => {
    if (envManaged(res)) return;
    const { id } = req.params;

    // Refusing this is what keeps auth from becoming unmanageable without
    // hand-deleting auth.json. Turning auth off entirely stays separate and
    // explicit.
    if (policy.isLastAdminKey(id)) {
      res.status(409).json({
        error:
          'This is the last admin key — revoking it would leave no way to manage this router. ' +
          'Create another admin key first, or turn authentication off.',
      });
      return;
    }

    if (!policy.revokeKey(id)) {
      res.status(404).json({ error: `No key ${id}` });
      return;
    }
    logger.info('API key revoked', { id, source: sourceKey(req) });
    res.status(204).end();
  });

  /** Turn auth off again. Refused unless the router is bound to loopback:
   * index.ts refuses to *start* unauthenticated off-machine, and allowing it
   * to be switched off at runtime would route straight around that. */
  router.delete(TOKEN_PATH, (req, res) => {
    if (envManaged(res)) return;
    if (!isLoopbackHost(bindHost)) {
      res.status(409).json({
        error: `Refusing to disable authentication while bound to ${bindHost}. ` +
          'This router would be reachable off-machine with no credential.',
      });
      return;
    }
    policy.disable();
    logger.warn('All API keys removed — authentication is now off', { source: sourceKey(req) });
    res.clearCookie(AUTH_COOKIE, { ...cookieOptions(req), maxAge: undefined });
    res.status(204).end();
  });

  router.get('/login', (req, res) => {
    if (!policy.required) {
      res.redirect('/');
      return;
    }
    res.type('html').send(loginPage());
  });

  router.post('/login', (req, res) => {
    if (!policy.required) {
      res.redirect('/');
      return;
    }
    const key = sourceKey(req);
    if (limiter.isBlocked(key)) {
      res.setHeader('Retry-After', String(limiter.retryAfterSeconds(key)));
      res.status(429).type('html').send(loginPage('Too many attempts. Wait a minute.'));
      return;
    }

    const body = req.body as { token?: string } | undefined;
    const presented = typeof body?.token === 'string' ? body.token : '';
    if (presented && policy.verify(presented)) {
      limiter.recordSuccess(key);
      // The cookie carries what the user presented, not a server-side copy —
      // with a stored token the router only ever holds the hash.
      res.cookie(AUTH_COOKIE, presented, cookieOptions(req));
      res.redirect('/');
      return;
    }

    limiter.recordFailure(key);
    logger.warn('Failed login attempt', { source: key });
    res.status(401).type('html').send(loginPage('Incorrect token.'));
  });

  router.post('/logout', (req, res) => {
    res.clearCookie(AUTH_COOKIE, { ...cookieOptions(req), maxAge: undefined });
    res.status(204).end();
  });

  // Delegates to the same policy object the middleware uses, so creating or
  // revoking a key is effective on the terminal socket at the same instant as
  // on the REST API — and applies the SAME scope rule, so a webhook-scoped key
  // cannot open a shell.
  const allows = (req: IncomingMessage, method = 'GET', pathname = '/'): AuthDecision => {
    const result = policy.authenticate(req);
    if (!result.ok) return 'unauthenticated';
    return scopeAllows(result.scope ?? 'admin', method, pathname) ? 'ok' : 'forbidden';
  };

  return { middleware, router, allows };
}
