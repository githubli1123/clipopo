import { createAppError } from '@clipopo/shared';
import type { MiddlewareHandler } from 'hono';
import type { ServerAppVariables } from '../http.js';

export interface RateLimitOptions {
  readonly windowMs: number;
  readonly maxRequests: number;
  readonly scope: string;
  readonly now?: () => number;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

function resolveClientKey(forwardedFor: string | undefined, realIp: string | undefined): string {
  const firstForwarded = forwardedFor?.split(',')[0]?.trim();
  if (firstForwarded) {
    return firstForwarded;
  }
  const trimmedReal = realIp?.trim();
  return trimmedReal || 'unknown';
}

export function createRateLimitMiddleware(
  options: RateLimitOptions,
): MiddlewareHandler<{ Variables: ServerAppVariables }> {
  const buckets = new Map<string, BucketEntry>();
  const nowFn = options.now ?? (() => Date.now());

  return async (c, next) => {
    const nowMs = nowFn();
    if (buckets.size > 1000) {
      for (const [key, entry] of buckets) {
        if (entry.resetAt <= nowMs) {
          buckets.delete(key);
        }
      }
    }

    const clientIp = resolveClientKey(c.req.header('x-forwarded-for'), c.req.header('x-real-ip'));
    const bucketKey = `${options.scope}:${clientIp}`;
    const existing = buckets.get(bucketKey);

    if (!existing || existing.resetAt <= nowMs) {
      buckets.set(bucketKey, { count: 1, resetAt: nowMs + options.windowMs });
      await next();
      return;
    }

    if (existing.count >= options.maxRequests) {
      throw Object.assign(
        new Error('Too many authentication attempts, please try again later'),
        createAppError('RATE_LIMITED', 'Too many authentication attempts, please try again later', {
          retryable: true,
        }),
      );
    }

    existing.count += 1;
    await next();
  };
}
