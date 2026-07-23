import { Router } from 'express';
import { z } from 'zod';
import type { SessionRegistry } from '../registry/SessionRegistry.js';
import { ValidationError } from '../lib/errors.js';
import type { AgentType, SessionStatus } from '../types.js';

const CreateSessionSchema = z.object({
  agentType: z.enum(['claude', 'codex']),
  workDir: z.string().min(1),
  metadata: z.record(z.string()).optional(),
});

export function sessionsRouter(registry: SessionRegistry): Router {
  const router = Router();

  router.post('/sessions', async (req, res, next) => {
    try {
      const parsed = CreateSessionSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
      }
      const record = await registry.create(parsed.data);
      res.status(201).json(record);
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
