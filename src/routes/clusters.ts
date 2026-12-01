import { Router } from 'express';
import { z } from 'zod';
import type { ClusterService } from '../clusters/ClusterService.js';
import { ValidationError } from '../lib/errors.js';

const NameSchema = z.object({ name: z.string() });
// `clusterId` must be PRESENT, and may be null to leave the cluster — same rule
// as PATCH /sessions/:id's name: a body that omits the key is a client bug, and
// a 200 that changed nothing hides it.
const AssignSchema = z.object({ clusterId: z.string().min(1).nullable() });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => i.message).join('; '));
  return parsed.data;
}

/** Operator-side cluster management. Admin-scoped like everything outside
 * /webhooks — a webhook key must not be able to rearrange who can talk to
 * whom. Agents never reach these; their side is the /internal routes. */
export function clustersRouter(clusters: ClusterService): Router {
  const router = Router();

  router.get('/clusters', (_req, res) => {
    res.json(clusters.list());
  });

  router.post('/clusters', (req, res, next) => {
    try {
      res.status(201).json(clusters.create(parse(NameSchema, req.body).name));
    } catch (err) {
      next(err);
    }
  });

  router.patch('/clusters/:id', (req, res, next) => {
    try {
      res.json(clusters.rename(req.params.id, parse(NameSchema, req.body).name));
    } catch (err) {
      next(err);
    }
  });

  router.delete('/clusters/:id', (req, res, next) => {
    try {
      clusters.remove(req.params.id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.get('/clusters/:id/messages', (req, res, next) => {
    try {
      res.json(clusters.messages(req.params.id));
    } catch (err) {
      next(err);
    }
  });

  router.put('/sessions/:id/cluster', (req, res, next) => {
    try {
      res.json(clusters.assign(req.params.id, parse(AssignSchema, req.body).clusterId));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
