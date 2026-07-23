import express, { type ErrorRequestHandler } from 'express';
import { buildAdapterRegistry } from './adapters/AdapterRegistry.js';
import type { ClaudeAdapter } from './adapters/claude/ClaudeAdapter.js';
import type { SessionAdapter } from './adapters/SessionAdapter.js';
import { config } from './config.js';
import { EventStore } from './delivery/eventStore.js';
import { statusCodeForError } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { SessionRegistry } from './registry/SessionRegistry.js';
import { sessionsRouter } from './routes/sessions.js';
import { webhooksRouter } from './routes/webhooks.js';
import { statusRouter } from './routes/status.js';
import type { AgentType } from './types.js';

export interface BuildServerOptions {
  /** Override the adapter registry — used by tests to inject a mock adapter
   * instead of spawning real Claude/Codex processes. */
  adapters?: Record<AgentType, SessionAdapter>;
  dataDir?: string;
}

export function buildServer(options: BuildServerOptions = {}) {
  const app = express();
  app.use(express.json({ limit: '256kb' }));
  // Some webhook senders POST plain text/other content types — accept it as
  // a raw body too, routes/webhooks.ts falls back to treating it as content.
  app.use(express.text({ type: ['text/*', 'application/octet-stream'], limit: '256kb' }));

  const dataDir = options.dataDir ?? config.dataDir;
  const adapters = options.adapters ?? buildAdapterRegistry(dataDir, config.callbackBaseUrl);
  const eventStore = new EventStore();
  const registry = new SessionRegistry(adapters, dataDir, eventStore);

  app.get('/health', (_req, res) => res.json({ ok: true }));

  app.use(sessionsRouter(registry));
  app.use(webhooksRouter(registry, adapters, eventStore));
  app.use(statusRouter(registry, eventStore));

  // Internal route: the Claude channel subprocess's `reply` tool POSTs here
  // when Claude replies. Not part of the public API surface.
  app.post('/internal/adapters/claude/:sessionId/reply', (req, res) => {
    const { text, eventId } = req.body as { text?: string; eventId?: string };
    if (!text) {
      res.status(400).json({ error: 'Missing "text"' });
      return;
    }
    const claudeAdapter = adapters.claude as Partial<ClaudeAdapter>;
    const delivered = claudeAdapter.handleReplyFromChannel?.(req.params.sessionId, text, eventId) ?? false;
    if (!delivered) {
      res.status(404).json({ error: 'No live session/reply handler for this session id' });
      return;
    }
    res.status(202).json({ ok: true });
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
