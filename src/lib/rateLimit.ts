import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { sourceKey } from './auth.js';

/**
 * Small in-memory request limiter. Adequate for a single-instance,
 * single-operator tool; it is not a distributed limiter and does not try to be.
 *
 * Separate from the auth-failure limiter in lib/auth.ts, which counts only
 * failed credentials. This one bounds *cost*: POST /sessions spawns a pty and a
 * Claude cold start, so an unbounded loop against it is a local denial of
 * service — and the same cap is the runaway guardrail the future
 * `spawn_session` MCP tool will need.
 */

interface Rule {
  /** Matches the start of the request path. */
  prefix: string;
  method?: string;
  max: number;
  windowMs: number;
}

/** Ordered: the first matching rule wins, so specific paths precede the
 * catch-all. */
export const DEFAULT_RULES: Rule[] = [
  { prefix: '/sessions', method: 'POST', max: 10, windowMs: 60_000 },
  { prefix: '/webhooks/', method: 'POST', max: 120, windowMs: 60_000 },
  { prefix: '/', max: 600, windowMs: 60_000 },
];

function ruleFor(rules: Rule[], req: Request): Rule | undefined {
  return rules.find(
    (rule) =>
      req.path.startsWith(rule.prefix) && (!rule.method || rule.method === req.method),
  );
}

export function rateLimiter(rules: Rule[] = DEFAULT_RULES): RequestHandler {
  const counters = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const rule = ruleFor(rules, req);
    if (!rule) return next();

    // Keyed on the socket address, never X-Forwarded-For: that header is
    // client-settable, so an attacker could rotate it for unlimited requests.
    // Behind a proxy everyone shares one bucket, which is the safe direction.
    const key = `${rule.prefix}:${rule.method ?? '*'}:${sourceKey(req)}`;
    const now = Date.now();
    let entry = counters.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + rule.windowMs };
      counters.set(key, entry);
    }

    entry.count += 1;
    if (entry.count > rule.max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      res.status(429).json({ error: 'Rate limit exceeded' });
      return;
    }

    next();
  };
}
