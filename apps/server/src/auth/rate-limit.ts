import { throwAppError } from '@clipopo/shared';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, MiddlewareHandler } from 'hono';
import type { ServerAppVariables } from '../http.js';

export interface RateLimitOptions {
  readonly windowMs: number;
  readonly maxRequests: number;
  readonly scope: string;
  readonly trustProxy?: boolean;
  readonly now?: () => number;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

function readSocketRemoteAddress(c: Context<{ Variables: ServerAppVariables }>): string | null {
  try {
    const info = getConnInfo(c);
    const addr = info.remote.address?.trim();
    return addr || null;
  } catch {
    return null;
  }
}

function resolveClientKey(
  c: Context<{ Variables: ServerAppVariables }>,
  trustProxy: boolean,
): string {
  if (trustProxy) {
    const realIp = c.req.header('x-real-ip')?.trim();
    if (realIp) {
      return realIp;
    }
    const firstForwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    if (firstForwarded) {
      return firstForwarded;
    }
  }
  return readSocketRemoteAddress(c) ?? 'unknown';
}

export function createRateLimitMiddleware(
  options: RateLimitOptions,
): MiddlewareHandler<{ Variables: ServerAppVariables }> {
  const buckets = new Map<string, BucketEntry>();
  const nowFn = options.now ?? (() => Date.now());
  const trustProxy = options.trustProxy ?? false;

  return async (c, next) => {
    const nowMs = nowFn();
    if (buckets.size > 1000) {
      for (const [key, entry] of buckets) {
        if (entry.resetAt <= nowMs) {
          buckets.delete(key);
        }
      }
    }

    const clientIp = resolveClientKey(c, trustProxy);
    const bucketKey = `${options.scope}:${clientIp}`;
    const existing = buckets.get(bucketKey);

    if (!existing || existing.resetAt <= nowMs) {
      buckets.set(bucketKey, { count: 1, resetAt: nowMs + options.windowMs });
      await next();
      return;
    }

    if (existing.count >= options.maxRequests) {
      throwAppError('RATE_LIMITED', 'Too many authentication attempts, please try again later', {
        retryable: true,
      });
    }

    existing.count += 1;
    await next();
  };
}
