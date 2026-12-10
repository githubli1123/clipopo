import type { MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import type { ServerAppVariables } from './http.js';

export interface ServerCorsConfig {
  readonly allowedOrigins?: readonly string[];
  readonly nodeEnv?: string;
}

const DEV_LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
const EXTENSION_ORIGIN_RE = /^(chrome|moz)-extension:\/\/[a-z0-9-]+$/i;

export function resolveAllowedOrigin(origin: string, config: ServerCorsConfig): string | null {
  if (!origin) {
    return null;
  }
  const allowlist = config.allowedOrigins;
  if (allowlist && allowlist.length > 0) {
    if (allowlist.includes('*')) {
      return '*';
    }
    return allowlist.includes(origin) ? origin : null;
  }
  if ((config.nodeEnv ?? 'development') === 'production') {
    return null;
  }
  if (DEV_LOCAL_ORIGIN_RE.test(origin) || EXTENSION_ORIGIN_RE.test(origin)) {
    return origin;
  }
  return null;
}

export function createCorsMiddleware(
  config: ServerCorsConfig = {},
): MiddlewareHandler<{ Variables: ServerAppVariables }> {
  return cors({
    origin: (origin) => resolveAllowedOrigin(origin, config),
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-Trace-Id'],
    exposeHeaders: ['X-Trace-Id'],
    maxAge: 600,
  });
}
