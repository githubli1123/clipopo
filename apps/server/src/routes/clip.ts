import { clipDocument } from '@clipopo/clip-engine';
import { CleanRequestSchema, type SiteSpecsResponse } from '@clipopo/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import type { SiteSpecRegistry } from '../clip/site-spec-registry.js';
import type { ServerAppVariables } from '../http.js';
import { BODY_LIMITS, createBodyLimitMiddleware } from './body-limit.js';
import { okEnvelope, parseJsonBody, requireAuthUser } from './helpers.js';

export function createClipRoutes(deps: {
  readonly siteSpecRegistry: SiteSpecRegistry;
  readonly authMiddleware: MiddlewareHandler<{ Variables: ServerAppVariables }>;
}): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();

  router.post(
    '/clean',
    deps.authMiddleware,
    createBodyLimitMiddleware(BODY_LIMITS.clean),
    async (c) => {
      requireAuthUser(c);
      const input = await parseJsonBody(c, CleanRequestSchema);
      const result = await clipDocument(input, deps.siteSpecRegistry.getSpecs());
      return okEnvelope(c, result, 200);
    },
  );

  router.get('/clip/site-specs', deps.authMiddleware, (c) => {
    requireAuthUser(c);
    const specs = deps.siteSpecRegistry.getSpecs();
    const payload: SiteSpecsResponse = {
      version: deps.siteSpecRegistry.getVersion(),
      count: specs.length,
      specs: [...specs],
    };
    return okEnvelope(c, payload, 200);
  });

  return router;
}
