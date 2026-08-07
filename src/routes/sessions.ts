import { Router } from 'express';
import { z } from 'zod';
import type { SessionRegistry } from '../registry/SessionRegistry.js';
import { ValidationError } from '../lib/errors.js';
import type { AgentType, SessionStatus } from '../types.js';

const CreateSessionSchema = z.object({
  agentType: z.enum(['claude', 'codex']),
  workDir: z.string().min(1),
  name: z.string().optional(),
  metadata: z.record(z.string()).optional(),
});

// `name` must be PRESENT, and may be null. A body that simply omits it is a
// mistake — a typo'd key, a client sending the wrong shape — and answering 200
// to a request that changed nothing is how that goes unnoticed. Null and ""
// both mean "clear it"; normalizeSessionName collapses the two.
const RenameSessionSchema = z.object({
  name: z.string().nullable(),
});

export function sessionsRouter(registry: SessionRegistry): Router {
  const router = Router();

  // Returns 201 immediately with the record in `starting`; the agent spawns in
  // the background and the record moves to `running` or `error` (+ lastError).
  // Poll GET /sessions/:id to observe the transition.
  router.post('/sessions', (req, res, next) => {
    try {
      const parsed = CreateSessionSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
      }
      res.status(201).json(registry.create(parsed.data));
    } catch (err) {
      next(err);
    }
  });

  // Relaunches a stopped session with its conversation intact. Like POST
  // /sessions this returns immediately with the record in `starting` and the
  // spawn continuing in the background — poll GET /sessions/:id.
  //
  // Already covered by the tight POST /sessions rate-limit rule (it matches on
  // the /sessions prefix + method), which is what we want: this spawns an
  // agent, so it belongs under the spawn cap and not the general one.
  router.post('/sessions/:id/resume', (req, res, next) => {
    try {
      res.status(202).json(registry.resume(req.params.id));
    } catch (err) {
      next(err);
    }
  });

  router.get('/sessions', (req, res, next) => {
    try {
      const agentType = req.query.agentType as AgentType | undefined;
      const status = req.query.status as SessionStatus | undefined;
      res.json(registry.list({ agentType, status }));
    } catch (err) {
      next(err);
    }
  });

  router.get('/sessions/:id', (req, res, next) => {
    try {
      res.json(registry.get(req.params.id));
    } catch (err) {
      next(err);
    }
  });

  // Renaming is bookkeeping, not a spawn, so it deliberately falls to the
  // general rate-limit bucket rather than the tight POST /sessions cap — that
  // rule matches on method as well as prefix, so PATCH misses it by design.
  router.patch('/sessions/:id', (req, res, next) => {
    try {
      const parsed = RenameSessionSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
      }
      res.json(registry.rename(req.params.id, parsed.data.name));
    } catch (err) {
      next(err);
    }
  });

  router.delete('/sessions/:id', async (req, res, next) => {
    try {
      await registry.remove(req.params.id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  return router;
}
