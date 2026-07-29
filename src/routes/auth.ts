import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import express, { Router } from 'express';
import { AUTH_COOKIE, AuthFailureLimiter, isAuthenticated, secretsMatch, sourceKey } from '../lib/auth.js';
import { logger } from '../lib/logger.js';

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
   * handler — one implementation, two call sites, so they cannot drift. */
  allows: (req: IncomingMessage) => boolean;
}

export function buildAuthGate(token: string | undefined): AuthGate {
  const limiter = new AuthFailureLimiter();

  const middleware: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    if (!token || isPublic(req.path)) return next();

    const key = sourceKey(req);
    if (limiter.isBlocked(key)) {
      res.setHeader('Retry-After', String(limiter.retryAfterSeconds(key)));
      res.status(429).json({ error: 'Too many failed authentication attempts' });
      return;
    }

    if (isAuthenticated(req, token)) {
      limiter.recordSuccess(key);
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
  // out" control would be a dead button.
  router.get('/auth/status', (_req, res) => res.json({ required: Boolean(token) }));

  router.get('/login', (req, res) => {
    if (!token) {
      res.redirect('/');
      return;
    }
    res.type('html').send(loginPage());
  });

  router.post('/login', (req, res) => {
    if (!token) {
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
    if (presented && secretsMatch(presented, token)) {
      limiter.recordSuccess(key);
      res.cookie(AUTH_COOKIE, token, cookieOptions(req));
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

  return { middleware, router, allows: (req: IncomingMessage) => isAuthenticated(req, token) };
}
