import { Router } from 'express';
import type { SessionRegistry } from '../registry/SessionRegistry.js';
import type { EventStore } from '../delivery/eventStore.js';

export function statusRouter(registry: SessionRegistry, eventStore: EventStore): Router {
  const router = Router();

  router.get('/sessions/:id/events', (req, res, next) => {
    try {
      registry.get(req.params.id); // 404s if missing
      res.json(eventStore.get(req.params.id));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
