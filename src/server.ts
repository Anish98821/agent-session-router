import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler } from 'express';
import { buildAdapterRegistry } from './adapters/AdapterRegistry.js';
import type { ClaudeAdapter } from './adapters/claude/ClaudeAdapter.js';
import type { SessionAdapter } from './adapters/SessionAdapter.js';
import { config } from './config.js';
import { isInside } from './lib/workspaceRoots.js';
import { EventStore } from './delivery/eventStore.js';
import { statusCodeForError } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { SessionRegistry } from './registry/SessionRegistry.js';
import { credentialFrom } from './lib/auth.js';
import { AuthPolicy, resolveAuthPolicy } from './lib/authPolicy.js';
import { PinLock } from './lib/pinLock.js';
import { rateLimiter } from './lib/rateLimit.js';
import { buildAuthGate } from './routes/auth.js';
import { sessionsRouter } from './routes/sessions.js';
import { webhooksRouter } from './routes/webhooks.js';
import { statusRouter } from './routes/status.js';
import { filesystemRouter } from './routes/filesystem.js';
import { clustersRouter } from './routes/clusters.js';
import { ClusterService } from './clusters/ClusterService.js';
import type { AgentType } from './types.js';

export interface BuildServerOptions {
  /** Override the adapter registry — used by tests to inject a mock adapter
   * instead of spawning real Claude/Codex processes. */
  adapters?: Record<AgentType, SessionAdapter>;
  dataDir?: string;
  /** Overrides `config.authToken`. Tests set this to exercise the gate without
   * mutating process env; `undefined` means auth is off. Behaves exactly like
   * the env var, i.e. the token cannot be rotated from the UI. */
  authToken?: string;
  /** The already-resolved policy. `index.ts` passes the same instance it used
   * to decide whether to refuse a non-loopback bind — two policies reading the
   * same auth.json would be two sources of truth for one secret. */
  authPolicy?: AuthPolicy;
  /** Directories a session may be rooted at, and the picker may list.
   * Defaults to `config.allowedRoots`. */
  allowedRoots?: string[];
  /** Set false to disable request rate limiting. Tests that fire many requests
   * in a tight loop turn it off; production never should. */
  rateLimit?: boolean;
  /** The UI PIN lock. Injected by tests; defaults to one rooted at `dataDir`. */
  pinLock?: PinLock;
  /** Overrides `config.clustersEnabled` (shelved, off by default). */
  clusters?: boolean;
}

/** The webhook route parses a LARGER body than everything else, because an
 * event may now carry an image content block and a full-screen PNG does not fit
 * in 256kb once base64'd (see lib/content.ts).
 *
 * This — not MAX_BLOCKS × MAX_IMAGE_BYTES — is the effective outer bound on one
 * request. The per-block caps stop any single block from dominating a payload;
 * this stops the payload. A body over it is a 413 from body-parser before any
 * handler runs. */
const WEBHOOK_JSON_LIMIT = '8mb';

export function buildServer(options: BuildServerOptions = {}) {
  const app = express();

  // RATE LIMITING GOES FIRST, ahead of the body parsers.
  //
  // It used to sit below them, which was harmless while every route parsed at
  // most 256kb. It stops being harmless the moment the webhook path accepts
  // 8mb: a parser in front of the limiter means an unauthenticated caller can
  // make the process buffer and parse a large body at whatever rate it likes,
  // and only then be told it is over its limit. The limiter reads nothing but
  // the method, the path and the socket address (lib/rateLimit.ts), so it has
  // no reason to run after parsing.
  //
  // It stays ahead of auth as well, so an unauthenticated flood is bounded too.
  if (options.rateLimit !== false) app.use(rateLimiter());

  // Mounted BEFORE the global parser and scoped to the one path that needs it.
  // body-parser marks a request once parsed and every later parser skips it, so
  // the global 256kb limit below never sees a webhook body.
  app.use('/webhooks', express.json({ limit: WEBHOOK_JSON_LIMIT }));

  app.use(express.json({ limit: '256kb' }));
  // Some webhook senders POST plain text/other content types — accept it as
  // a raw body too, routes/webhooks.ts falls back to treating it as content.
  // Deliberately NOT raised: this path produces a bare string, which the schema
  // caps at 64kb anyway, so a bigger limit would only buy a slower rejection.
  app.use(express.text({ type: ['text/*', 'application/octet-stream'], limit: '256kb' }));

  const dataDir = options.dataDir ?? config.dataDir;
  const adapters = options.adapters ?? buildAdapterRegistry(dataDir, config.callbackBaseUrl);
  const eventStore = new EventStore();
  const allowedRoots = options.allowedRoots ?? config.allowedRoots;
  const registry = new SessionRegistry(adapters, dataDir, eventStore, allowedRoots);

  // Exposed for things that need the wiring but can't be Express middleware —
  // the terminal WebSocket needs the raw http.Server, so it's attached in
  // index.ts. Kept on `locals` rather than changing the return type, so the
  // supertest-based tests keep working against a plain app.
  const clustersEnabled = options.clusters ?? config.clustersEnabled;
  // Not even constructed when shelved: it registers reply and running listeners
  // that would brief sessions about clusters the UI no longer shows.
  const clusters = clustersEnabled
    ? new ClusterService(registry, adapters, eventStore, dataDir)
    : undefined;

  app.locals.registry = registry;
  app.locals.adapters = adapters;
  app.locals.clusters = clusters;

  // Auth goes on BEFORE express.static and every router, so an unauthenticated
  // visitor gets the login form and not the app bundle.
  //
  // It does NOT cover the terminal WebSocket: that upgrade is served off the
  // raw http.Server and never enters this middleware stack. `authGate.allows`
  // is exposed on app.locals and checked explicitly in routes/terminal.ts —
  // if you touch either, keep both.
  //
  // (Rate limiting used to be mounted here. It now runs at the very top of this
  // function, ahead of the body parsers — see the note there.)

  // The brand mark, mounted DELIBERATELY AHEAD OF THE AUTH GATE.
  //
  // The sign-in page is server-rendered HTML shown to visitors who have no
  // credential yet, so anything it references must be reachable without one —
  // behind the gate, its logo would 401 and render as a broken image.
  //
  // This is a hole in "nothing is served unauthenticated", so it is kept as
  // narrow as it can be: a directory of its own containing only the logo PNGs
  // and the two Sora weights the login page is set in, mounted at its own path, never the built bundle. Do not move the
  // app's `public/` mount up here to match — that one stays behind the gate,
  // which is the whole reason an unauthenticated visitor gets a login form
  // instead of the application.
  const brandDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'brand');
  app.use('/brand', express.static(brandDir, { fallthrough: true, index: false }));

  // An explicit `authToken` option stands in for the env var, so tests that
  // pass one get env semantics (fixed, not rotatable) rather than accidentally
  // exercising a different code path from production.
  const authPolicy =
    options.authPolicy ??
    (options.authToken
      ? new AuthPolicy(options.authToken)
      : resolveAuthPolicy(config.authToken, dataDir));
  // The PIN is a second factor over the web UI; it lives in the same dataDir so
  // it survives a restart, which is what the rolling idle unlock relies on.
  const pinLock = options.pinLock ?? new PinLock(dataDir);
  const authGate = buildAuthGate(authPolicy, config.host, pinLock);
  app.locals.authGate = authGate;
  app.locals.authPolicy = authPolicy;
  app.locals.pinLock = pinLock;
  app.use(authGate.middleware);
  app.use(authGate.router);

  app.get('/health', (_req, res) => res.json({ ok: true }));

  // Session-management web UI (static, no build step) — lives one directory
  // up from both src/ (dev, via tsx) and dist/ (prod, after tsc), so this
  // relative path resolves the same in either case.
  const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
  app.use(express.static(publicDir));

  app.use(sessionsRouter(registry));
  app.use(webhooksRouter(registry, adapters, eventStore));
  app.use(statusRouter(registry, eventStore));
  // Same roots as session creation: a picker that offers folders POST
  // /sessions would refuse is incoherent, and the enumeration is itself a leak.
  app.use(filesystemRouter(allowedRoots));
  // Which shelved features this router has on, so the UI hides what isn't there.
  // Where a new session starts by default: the folder `asr start` was run from,
  // when sessions may run there; otherwise the first permitted root.
  const defaultWorkDir = allowedRoots.some((root) => isInside(root, process.cwd()))
    ? process.cwd()
    : (allowedRoots[0] ?? null);
  app.get('/features', (_req, res) => res.json({ clusters: Boolean(clusters), defaultWorkDir }));
  if (clusters) app.use(clustersRouter(clusters));

  // Internal route: the Claude channel subprocess's `reply` tool POSTs here
  // when Claude replies. Not part of the public API surface.
  //
  // This route is skipped by the operator auth middleware and authenticates
  // itself instead, on a per-session channel token. That is not a shortcut: the
  // channel subprocess is spawned by Claude Code and configured only through
  // env in its generated .mcp.json, so it cannot hold the operator secret.
  // Gating it on the operator token would 401 every reply — silently, since the
  // failure surfaces only inside the agent's tool result.
  app.post('/internal/adapters/claude/:sessionId/reply', (req, res) => {
    const claudeAdapter = adapters.claude as Partial<ClaudeAdapter>;
    const presented = credentialFrom(req);
    if (!claudeAdapter.verifyChannelToken?.(req.params.sessionId, presented)) {
      res.status(401).json({ error: 'Invalid channel token' });
      return;
    }

    const { text, eventId } = req.body as { text?: string; eventId?: string };
    if (!text) {
      res.status(400).json({ error: 'Missing "text"' });
      return;
    }
    const delivered = claudeAdapter.handleReplyFromChannel?.(req.params.sessionId, text, eventId) ?? false;
    if (!delivered) {
      res.status(404).json({ error: 'No live session/reply handler for this session id' });
      return;
    }
    res.status(202).json({ ok: true });
  });

  if (clusters) {
    // The agent side of clusters: `cluster_members` and `send_to` from the channel
    // subprocess. Same credential as the reply route above and for the same
    // reason. The session id in the path is the SENDER, and the channel token
    // proves the caller is that session's channel — so one agent cannot send as
    // another, and cluster membership is looked up from the router's own record,
    // never taken from the request.
    const channelAuthorized = (req: express.Request, res: express.Response): boolean => {
      const claudeAdapter = adapters.claude as Partial<ClaudeAdapter>;
      if (claudeAdapter.verifyChannelToken?.(req.params.sessionId, credentialFrom(req))) return true;
      res.status(401).json({ error: 'Invalid channel token' });
      return false;
    };

    app.get('/internal/adapters/claude/:sessionId/cluster', (req, res, next) => {
      if (!channelAuthorized(req, res)) return;
      try {
        res.json(clusters.peers(req.params.sessionId));
      } catch (err) {
        next(err);
      }
    });

    app.post('/internal/adapters/claude/:sessionId/send', async (req, res, next) => {
      if (!channelAuthorized(req, res)) return;
      try {
        const { to, text, replyTo } = (req.body ?? {}) as { to?: unknown; text?: unknown; replyTo?: unknown };
        const message = await clusters.send(req.params.sessionId, to, text, replyTo);
        res.status(202).json({ eventId: message.id, to: message.to, hop: message.hop });
      } catch (err) {
        next(err);
      }
    });
  }

  /**
   * SPA fallback, so `/settings` survives a refresh, a deep link and Back.
   *
   * Three things about its position and conditions are load-bearing:
   *
   * 1. **Registered after every API router.** Reached only when nothing else
   *    matched, so a typo'd endpoint still 404s as JSON. An API client handed
   *    an HTML page for a wrong path is a miserable thing to debug.
   * 2. **Behind `authGate.middleware`**, exactly like `express.static` above.
   *    A fallback in front of the gate would serve the app bundle to an
   *    unauthenticated visitor, undoing the "login form, not the bundle"
   *    property that putting auth before the static mount exists to give.
   * 3. **GET + `Accept: text/html` only**, and never `/internal/*` — that path
   *    carries its own credential and its 404s are read by a subprocess, not a
   *    browser.
   */
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/internal/')) return next();
    if (!req.accepts('html')) return next();
    res.sendFile(path.join(publicDir, 'index.html'), (err) => {
      // No built UI (server-only dev, or a source checkout without `npm run
      // build`). Fall through to the normal 404 rather than a confusing 500.
      if (err) next();
    });
  });

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = statusCodeForError(err);
    const message = err instanceof Error ? err.message : String(err);
    if (status >= 500) logger.error('Unhandled error', { error: message });
    res.status(status).json({ error: message });
  };
  app.use(errorHandler);

  return app;
}
