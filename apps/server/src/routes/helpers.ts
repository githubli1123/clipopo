import { createAppError, type ResultEnvelope } from '@clipopo/shared';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import type { AuthUserContext, ServerAppVariables } from '../http.js';

export type ServerContext = Context<{ Variables: ServerAppVariables }>;

export function okEnvelope<T>(
  c: ServerContext,
  value: T,
  status: ContentfulStatusCode = 200,
): Response {
  const traceId = c.get('traceId');
  const payload: ResultEnvelope<T> = {
    ok: true,
    traceId,
    value,
  };
  return c.json(payload, status, { 'x-trace-id': traceId });
}

export async function parseJsonBody<T>(c: ServerContext, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch (error: unknown) {
    throw Object.assign(
      new Error('Invalid JSON request body'),
      createAppError('INVALID_INPUT', 'Invalid JSON request body', {
        retryable: false,
        cause: error,
      }),
    );
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const detail = firstIssue
      ? `${firstIssue.path.join('.') || 'body'}: ${firstIssue.message}`
      : 'Validation failed';
    throw Object.assign(
      new Error(detail),
      createAppError('INVALID_INPUT', detail, { retryable: false }),
    );
  }
  return parsed.data;
}

export function requireAuthUser(c: ServerContext): AuthUserContext {
  const user = c.get('authUser');
  if (!user) {
    throw Object.assign(
      new Error('Authentication required'),
      createAppError('UNAUTHORIZED', 'Authentication required', { retryable: false }),
    );
  }
  return user;
}
