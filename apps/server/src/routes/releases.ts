import { ReleaseTargetSchema, throwAppError } from '@clipopo/shared';
import { Hono } from 'hono';
import { createRateLimitMiddleware } from '../auth/rate-limit.js';
import type { ServerAppVariables } from '../http.js';
import type { ReleaseStore } from '../releases/cos-release-store.js';
import { okEnvelope } from './helpers.js';

export interface ReleasesRateLimitConfig {
  readonly windowMs?: number;
  readonly maxRequests?: number;
  readonly now?: () => number;
}

const DEFAULT_RELEASES_WINDOW_MS = 60_000;
const DEFAULT_RELEASES_MAX_REQUESTS = 60;

export function createReleaseRoutes(deps: {
  readonly releaseStore?: ReleaseStore;
  readonly trustProxy?: boolean;
  readonly rateLimit?: ReleasesRateLimitConfig;
}): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();
  const limiter = createRateLimitMiddleware({
    scope: 'releases-latest',
    windowMs: deps.rateLimit?.windowMs ?? DEFAULT_RELEASES_WINDOW_MS,
    maxRequests: deps.rateLimit?.maxRequests ?? DEFAULT_RELEASES_MAX_REQUESTS,
    trustProxy: deps.trustProxy,
    now: deps.rateLimit?.now,
  });

  router.get('/latest', limiter, async (c) => {
    const rawTarget = c.req.query('target');
    let target: ReturnType<typeof ReleaseTargetSchema.parse> | undefined;
    if (rawTarget !== undefined && rawTarget.trim().length > 0) {
      const parsed = ReleaseTargetSchema.safeParse(rawTarget.trim());
      if (!parsed.success) {
        throwAppError('INVALID_INPUT', 'Invalid release target', { retryable: false });
      }
      target = parsed.data;
    }

    if (!deps.releaseStore) {
      throwAppError('NOT_FOUND', 'No release available', { retryable: false });
    }

    const latest = await deps.releaseStore.getLatestRelease(target);
    if (!latest) {
      throwAppError('NOT_FOUND', 'No release available', { retryable: false });
    }

    c.header('cache-control', 'no-store');
    return okEnvelope(c, latest, 200);
  });

  return router;
}
