import { clipDocument } from '@clipopo/clip-engine';
import { CleanRequestSchema, type ClipRulesResponse } from '@clipopo/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import type { RuleRegistry } from '../clip/rule-registry.js';
import type { ServerAppVariables } from '../http.js';
import { BODY_LIMITS, createBodyLimitMiddleware } from './body-limit.js';
import { okEnvelope, parseJsonBody, requireAuthUser } from './helpers.js';

export function createClipRoutes(deps: {
  readonly ruleRegistry: RuleRegistry;
  readonly authMiddleware: MiddlewareHandler<{ Variables: ServerAppVariables }>;
}): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();

  router.use('*', deps.authMiddleware);

  router.post('/clean', createBodyLimitMiddleware(BODY_LIMITS.clean), async (c) => {
    requireAuthUser(c);
    const input = await parseJsonBody(c, CleanRequestSchema);
    const result = await clipDocument(input, deps.ruleRegistry.getRules());
    return okEnvelope(c, result, 200);
  });

  router.get('/clip/rules', (c) => {
    requireAuthUser(c);
    const rules = deps.ruleRegistry.getRules();
    const payload: ClipRulesResponse = {
      version: deps.ruleRegistry.getVersion(),
      count: rules.length,
      rules: [...rules],
    };
    return okEnvelope(c, payload, 200);
  });

  return router;
}
