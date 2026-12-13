import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import express, { Router } from 'express';
import { AUTH_COOKIE, AuthFailureLimiter, PIN_COOKIE, pinCookieFrom, presentedCredential, sourceKey } from '../lib/auth.js';
import { PinLock } from '../lib/pinLock.js';
import { scopeAllows, type AuthPolicy } from '../lib/authPolicy.js';
import { KEY_SCOPES, type KeyScope } from '../lib/tokenStore.js';
import { arrivedViaProxy, isLocalRequest, isLoopbackHost } from '../lib/net.js';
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
const PIN_PATH = '/auth/pin';
const PIN_UNLOCK_PATH = '/auth/pin/unlock';
const PIN_LOCK_PATH = '/auth/pin/lock';

/** 423 Locked, not 401.
 *
 * The credential is valid and only the second factor is missing. A 401 would
 * send the SPA to the sign-in form (and `api.ts` redirects on 401), telling the
 * operator their key is wrong when it is fine.
 *
 * An HTML navigation is let through to the app bundle instead: the visitor is
 * already authenticated, so there is nothing to withhold, and the SPA renders
 * the lock overlay off the 423 its first API call gets. That keeps the lock
 * screen in the design system rather than as a second server-rendered page.
 */
function sendLocked(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' && (req.headers.accept ?? '').includes('text/html')) {
    return next();
  }
  res.status(423).json({ error: 'Locked', pin: true });
}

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
<link rel="icon" type="image/png" href="/brand/icon-tile.png">
<link rel="apple-touch-icon" href="/brand/icon-tile.png">
<style>
  /* Mirrors the web UI's tokens (webui/src/index.css) and its Input/Button
     components, so signing in looks like the app it leads to. Sora comes from
     /brand, the one public static mount. */
  @font-face { font-family:'Sora'; font-weight:400; font-display:swap;
               src:url(/brand/sora-latin-400-normal.woff2) format('woff2'); }
  @font-face { font-family:'Sora'; font-weight:500; font-display:swap;
               src:url(/brand/sora-latin-500-normal.woff2) format('woff2'); }
  :root { color-scheme: dark light;
          --bg:#050608; --fg:#e8ecf2; --muted:#8b94a5; --input:#212936;
          --input-fill:color-mix(in srgb, #212936 30%, transparent);
          --primary:#06b5e1; --error:#fb7185; }
  @media (prefers-color-scheme: light) {
    :root { --bg:#fbfcfd; --fg:#0f141a; --muted:#5c6675; --input:#e3e8ef;
            --input-fill:transparent; --error:#e11d48; }
  }
  body { min-height:100dvh; margin:0; display:grid; place-items:center;
         font:14px/1.5 'Sora',ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;
         -webkit-font-smoothing:antialiased;
         background:var(--bg); color:var(--fg); padding:1rem; }
  form { width:min(20rem,100%); display:grid; gap:.75rem; justify-items:stretch; }
  /* The lockup (mark + stacked wordmark), served from /brand — which is mounted AHEAD of the auth gate
     precisely so this page can load it without a credential. Two files rather
     than one plus filter:invert, which would turn the blue node orange. */
  .mark { width:200px; height:auto; justify-self:center; margin-bottom:1rem; }
  .on-light { display:none; }
  @media (prefers-color-scheme: light) {
    .on-dark { display:none; }
    .on-light { display:block; }
  }
  input, button { font:inherit; font-size:14px; height:2.25rem; box-sizing:border-box;
                  border-radius:.375rem; outline:none; }
  input { width:100%; padding:0 .75rem; border:1px solid var(--input);
          background:var(--input-fill); color:inherit;
          box-shadow:0 1px 2px rgb(0 0 0 / .05);
          transition:border-color .15s, box-shadow .15s; }
  input::placeholder { color:var(--muted); }
  input:focus-visible { border-color:var(--primary);
                        box-shadow:0 0 0 3px color-mix(in srgb, var(--primary) 50%, transparent); }
  button { padding:0 1rem; border:0; background:var(--primary); color:#fff;
           font-weight:500; cursor:pointer; transition:background .15s; }
  button:hover { background:color-mix(in srgb, var(--primary) 90%, transparent); }
  button:focus-visible { box-shadow:0 0 0 3px color-mix(in srgb, var(--primary) 50%, transparent); }
  p { margin:0; min-height:1rem; font-size:12px; color:var(--error); text-align:center; }
</style></head>
<body><form method="POST" action="/login">
  <img class="mark on-dark" src="/brand/banner-on-dark.png" alt="agent session router" width="200" height="98">
  <img class="mark on-light" src="/brand/banner-on-light.png" alt="agent session router" width="200" height="98">
  <input type="password" name="token" placeholder="Access key" autofocus
         autocomplete="current-password" aria-label="Access key">
  <button type="submit">Sign in</button>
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

/** `locked` is distinct from `unauthenticated` on purpose: the credential is
 * valid and only the PIN is missing, so the client shows a lock screen instead
 * of throwing the operator back to the sign-in form. */
export type AuthDecision = 'ok' | 'unauthenticated' | 'forbidden' | 'locked';

/**
 * Guards the one moment this API can be called without a credential: minting
 * the *first* key, when none is configured.
 *
 * `isLocalRequest` rather than a bare loopback check on the socket, because
 * `cloudflared` connects **from localhost** — so behind a tunnel every request
 * on earth has a loopback socket address. With the naive check, a router whose
 * auth.json was lost was one unauthenticated
 * POST from anywhere away from an admin key, i.e. a shell on the machine.
 *
 * `exposed` is the sticky half of that: a header check only sees the request in
 * front of it, and a request genuinely from the operator's own browser IS local
 * even while a tunnel is up and publishing the same port. So once *any* request
 * has arrived through a proxy, this router is treated as exposed for the rest
 * of the process and the bootstrap is refused even from loopback.
 */
function assertBootstrapAllowed(req: Request, res: Response, exposed: boolean): boolean {
  if (isLocalRequest(req) && !exposed) return true;
  logger.warn('Refused off-machine attempt to mint the first operator key', {
    source: req.socket.remoteAddress ?? '',
    viaProxy: arrivedViaProxy(req),
    routerExposed: exposed,
  });
  res.status(403).json({
    error:
      'The first key can only be created from this machine, and this router has been reached ' +
      'through a proxy or tunnel. Set ROUTER_AUTH_TOKEN / --auth-token instead.',
  });
  return false;
}

export function buildAuthGate(
  policy: AuthPolicy,
  bindHost = '127.0.0.1',
  pin = new PinLock(process.cwd()),
): AuthGate {
  const limiter = new AuthFailureLimiter();

  /** Has this router ever been reached through a proxy or tunnel?
   *
   * Sticky for the life of the process, and deliberately **not** configuration:
   * a flag the operator has to remember to set is insecure by omission — the
   * same reasoning that put the workDir allowlist in the core rather than in
   * each adapter's `preflight`. Kept in this closure rather than at module
   * level so it cannot leak between tests. */
  let exposed = false;

  /** Paths a locked-but-authenticated browser may still reach.
   *
   * The unlock call itself and status, obviously — without them there is no way
   * out of the lock.
   *
   * And **the built assets**, which is subtler and was a real bug: a locked
   * browser doing a fresh page load gets `index.html` through (it is an HTML
   * GET) but its `<script>` request carries `Accept: * /*`, which does not match
   * the HTML branch in `sendLocked` and so was answered 423. The bundle never
   * loaded and the page rendered *blank* — no lock screen, no error. The PIN
   * gates data, not the app shell, and the visitor is key-authenticated before
   * reaching here, so there is nothing in /assets to withhold from them. */
  const pinExempt = (pathname: string) =>
    pathname === PIN_UNLOCK_PATH ||
    pathname === PIN_LOCK_PATH ||
    pathname === '/auth/status' ||
    pathname === '/logout' ||
    pathname.startsWith('/assets/');

  /**
   * THE ENFORCEMENT RULE.
   *
   * The PIN applies to credentials presented by **cookie** — i.e. a browser —
   * and never to a bearer header. Without that distinction, switching a PIN on
   * would 423 every CI and monitoring sender you have configured, which is a
   * silent outage of the router's actual job.
   */
  const pinDecision = (
    result: { source?: string },
    req: Pick<Request, 'headers'>,
  ): { locked: boolean; refresh?: string } => {
    if (!pin.required || result.source !== 'cookie') return { locked: false };
    const checked = pin.check(pinCookieFrom(req));
    return { locked: !checked.unlocked, refresh: checked.refresh };
  };

  const middleware: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    // Noted for EVERY request, before any early return: /health is exactly the
    // path a tunnel's own probe hits first, and it is public.
    if (!exposed && arrivedViaProxy(req)) {
      exposed = true;
      logger.warn(
        'Request arrived through a proxy or tunnel — treating this router as publicly exposed. ' +
          'Creating the first key and disabling authentication are now refused.',
      );
    }

    // A PIN can be configured with no keys at all (loopback use), so the lock
    // is evaluated even when key auth is off. Public paths stay public.
    if (isPublic(req.path)) return next();

    if (!policy.required) {
      // No keys yet: the only state this happens in is a fresh data dir before
      // startup mints the first key (index.ts), or a test. Whatever the cause,
      // it is local-only: never serve it through a tunnel or to another host.
      if (!isLocalRequest(req) || exposed) {
        res.status(403).json({
          error:
            'No access key is set up yet, so this router answers only this machine, ' +
            'not a proxy or tunnel. Restart it locally to get a key.',
        });
        return;
      }
      const { locked, refresh } = pinDecision({ source: 'cookie' }, req);
      if (locked && !pinExempt(req.path)) return sendLocked(req, res, next);
      if (refresh) res.cookie(PIN_COOKIE, refresh, cookieOptions(req));
      return next();
    }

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
      // An admin key presented as a BEARER token clears any PIN lockout. This
      // is what makes the harsh global counter safe: the operator can always
      // recover with curl and their token, so an attacker cannot lock them out
      // of their own router.
      if (result.source === 'bearer' && result.scope === 'admin') pin.clearLockout();

      const { locked, refresh } = pinDecision(result, req);
      if (locked && !pinExempt(req.path)) return sendLocked(req, res, next);
      if (refresh) res.cookie(PIN_COOKIE, refresh, cookieOptions(req));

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
  router.get('/auth/status', (req, res) =>
    res.json({
      required: policy.required,
      source: policy.source,
      canManageKeys: policy.canManageKeys,
      pinRequired: pin.required,
      // Same class of fact as `required`: it says which control to render, and
      // an attacker learns it from a 423 anyway.
      pinUnlocked: pin.required ? pin.check(pinCookieFrom(req)).unlocked : true,
      pinUpdatedAt: pin.updatedAt ?? null,
    }),
  );

  /** Exchange the PIN for an unlock cookie. Reachable while locked — it is the
   * only way out — and rate-limited globally rather than per source, since a
   * per-IP counter is exactly what a distributed guess defeats. */
  router.post(PIN_UNLOCK_PATH, (req, res) => {
    if (!pin.required) {
      res.status(409).json({ error: 'No PIN is set' });
      return;
    }
    if (pin.lockedOut) {
      res.setHeader('Retry-After', String(pin.retryAfterSeconds));
      res.status(429).json({
        error: 'Too many incorrect PINs. Wait, or present an admin key as a bearer token to clear it.',
        retryAfterSeconds: pin.retryAfterSeconds,
      });
      return;
    }

    const body = (req.body ?? {}) as { pin?: unknown };
    const cookie = typeof body.pin === 'string' ? pin.unlock(body.pin) : undefined;
    if (!cookie) {
      logger.warn('Incorrect PIN', { source: sourceKey(req) });
      res.status(401).json({
        error: 'Incorrect PIN',
        ...(pin.lockedOut ? { retryAfterSeconds: pin.retryAfterSeconds } : {}),
      });
      return;
    }

    res.cookie(PIN_COOKIE, cookie, cookieOptions(req));
    res.json({ unlocked: true });
  });

  /** Lock this browser now, without signing out: drops only the unlock cookie,
   * so the key cookie stays and the PIN gets you straight back in. Exempt from
   * the PIN gate — locking an already-locked browser is a harmless no-op. */
  router.post(PIN_LOCK_PATH, (req, res) => {
    res.clearCookie(PIN_COOKIE, { ...cookieOptions(req), maxAge: undefined });
    res.status(204).end();
  });

  /** Set or replace the PIN. Admin only — it is reached through the normal gate,
   * so a webhook-scoped key is already 403 by `scopeAllows`. */
  router.post(PIN_PATH, (req, res) => {
    const body = (req.body ?? {}) as { pin?: unknown };
    if (typeof body.pin !== 'string' || !/^\d{6}$/.test(body.pin)) {
      res.status(400).json({ error: 'PIN must be exactly 6 digits' });
      return;
    }
    pin.set(body.pin);
    // Setting the PIN rotates the unlock secret, so the caller's own session is
    // now locked too. Hand them a fresh unlock rather than making them
    // immediately type what they just chose.
    const cookie = pin.unlock(body.pin);
    if (cookie) res.cookie(PIN_COOKIE, cookie, cookieOptions(req));
    logger.info('UI PIN set', { source: sourceKey(req) });
    res.status(201).json({ pinRequired: true });
  });

  router.delete(PIN_PATH, (req, res) => {
    pin.clear();
    logger.warn('UI PIN removed', { source: sourceKey(req) });
    res.clearCookie(PIN_COOKIE, { ...cookieOptions(req), maxAge: undefined });
    res.status(204).end();
  });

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
    if (!policy.required && !assertBootstrapAllowed(req, res, exposed)) return;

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

    // The main key is never revoked, so there is always a way in; rotate it
    // instead. The last-admin rule below still covers any other admin key.
    if (id === policy.primaryKeyId()) {
      res.status(409).json({ error: 'This is the main key. It cannot be revoked; rotate it instead.' });
      return;
    }
    if (policy.isLastAdminKey(id)) {
      res.status(409).json({
        error:
          'This is the last admin key — revoking it would leave no way to manage this router. ' +
          'Create another admin key first.',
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

  /** New value for a key, same id, name and scope. The old value stops working
   * at once. If the caller's own browser is signed in with this key, its cookie
   * moves to the new value so rotating doesn't sign them out. */
  router.post(`${KEYS_PATH}/:id/rotate`, (req, res) => {
    if (envManaged(res)) return;
    const rotated = policy.rotateKey(req.params.id);
    if (!rotated) {
      res.status(404).json({ error: `No key ${req.params.id}` });
      return;
    }
    if (req.authKeyId === rotated.key.id && presentedCredential(req)?.source === 'cookie') {
      res.cookie(AUTH_COOKIE, rotated.token, cookieOptions(req));
    }
    logger.info('API key rotated', { id: rotated.key.id, source: sourceKey(req) });
    res.json(rotated);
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
      // The marker lets the web UI tell a fresh sign-in from a reload, so it
      // can offer to set a PIN once instead of on every visit.
      res.redirect('/?signedIn=1');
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
    // Same rule as the REST gate: with no key yet, nothing off-machine.
    if (!policy.required && (!isLocalRequest(req) || exposed)) return 'unauthenticated';
    const result = policy.authenticate(req);
    if (!result.ok) return 'unauthenticated';
    if (!scopeAllows(result.scope ?? 'admin', method, pathname)) return 'forbidden';
    // The terminal is the most sensitive surface there is, so the PIN covers it
    // by the same cookie-means-browser rule the REST gate uses.
    if (pin.required && result.source === 'cookie' && !pin.check(pinCookieFrom(req)).unlocked) {
      return 'locked';
    }
    return 'ok';
  };

  return { middleware, router, allows };
}
