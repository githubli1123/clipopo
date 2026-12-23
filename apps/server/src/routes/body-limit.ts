import { randomUUID } from 'node:crypto';
import { MAX_CLOUD_BLOB_BYTES, type ResultEnvelope } from '@clipopo/shared';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ServerAppVariables } from '../http.js';

export const BODY_LIMITS = {
  auth: 1 * 1024 * 1024,
  blobCheck: 1 * 1024 * 1024,
  clean: 12 * 1024 * 1024,
  syncPush: 20 * 1024 * 1024,
  blobUpload: MAX_CLOUD_BLOB_BYTES,
  diagnosticReport: 2_500_000,
} as const;

export function createBodyLimitMiddleware(
  maxSize: number,
): MiddlewareHandler<{ Variables: ServerAppVariables }> {
  return bodyLimit({
    maxSize,
    onError: (c) => {
      const rawTrace: unknown = c.get('traceId' as never);
      const traceId = typeof rawTrace === 'string' && rawTrace.length > 0 ? rawTrace : randomUUID();
      const payload: ResultEnvelope<never> = {
        ok: false,
        traceId,
        error: {
          code: 'INVALID_INPUT',
          message: `Request body exceeds ${maxSize} byte limit`,
          retryable: false,
        },
      };
      return c.json(payload, 413, { 'x-trace-id': traceId });
    },
  });
}
