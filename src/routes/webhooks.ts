import { Router } from 'express';
import { z } from 'zod';
import type { SessionRegistry } from '../registry/SessionRegistry.js';
import type { SessionAdapter } from '../adapters/SessionAdapter.js';
import type { EventStore } from '../delivery/eventStore.js';
import { registerCallback } from '../delivery/callbackClient.js';
import { SessionNotRunningError, ValidationError } from '../lib/errors.js';
import { newEventId } from '../lib/ids.js';
import { assertSafeCallbackUrl } from '../lib/safeFetch.js';
import { EventContentSchema } from '../lib/content.js';
import { config } from '../config.js';
import type { AgentType } from '../types.js';

const META_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const WebhookEnvelopeSchema = z.object({
  // A bare string or an array of content blocks. lib/content.ts owns both
  // spellings and their caps, so this route cannot drift from the type or from
  // what the channel is able to carry.
  content: EventContentSchema,
  callback_url: z.string().url().optional(),
  meta: z.record(z.string()).optional(),
});

function sanitizeMeta(meta: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!meta) return undefined;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (META_KEY_RE.test(k)) clean[k] = v;
  }
  return Object.keys(clean).length ? clean : undefined;
}

export function webhooksRouter(
  registry: SessionRegistry,
  adapters: Record<AgentType, SessionAdapter>,
  eventStore: EventStore,
): Router {
  const router = Router();
  // `adapters` is looked up per-request by the target session's agentType,
  // which is what keeps this route agent-agnostic. Reserved room for a v2
  // rule-based router that picks among multiple candidate sessions.

  router.post('/webhooks/:sessionId', async (req, res, next) => {
    try {
      const session = registry.get(req.params.sessionId);
      if (session.status !== 'running') {
        throw new SessionNotRunningError(session.id, session.status);
      }

      // Be lenient: if the body isn't a JSON envelope shape, treat the raw
      // body as the content. Only a real JSON envelope can carry callback_url.
      let envelope: z.infer<typeof WebhookEnvelopeSchema>;
      if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
        const parsed = WebhookEnvelopeSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
        }
        envelope = parsed.data;
      } else {
        const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf-8') : String(req.body ?? '');
        if (!raw) throw new ValidationError('Request body was empty');
        envelope = { content: raw };
      }

      // Validate before accepting the event, so a caller that sent an
      // unreachable-by-policy callback_url learns at POST time rather than
      // having the reply silently vanish into a logged warning much later.
      if (envelope.callback_url) {
        await assertSafeCallbackUrl(envelope.callback_url, {
          allowPrivate: config.allowPrivateCallbacks,
        });
      }

      const event = {
        id: newEventId(),
        sessionId: session.id,
        content: envelope.content,
        meta: sanitizeMeta(envelope.meta),
        receivedAt: new Date().toISOString(),
      };
      eventStore.recordEvent(event);
      if (envelope.callback_url) registerCallback(event.id, envelope.callback_url);

      const handle = registry.getHandle(session.id);
      if (!handle) throw new ValidationError('Session has no live adapter handle');
      await adapters[session.agentType].deliver(handle, event);

      res.status(202).json({ eventId: event.id });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
