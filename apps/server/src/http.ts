import { randomUUID } from 'node:crypto';
import type { LoggerPort } from '@clipopo/core';
import {
  createAppError,
  httpStatusForErrorCode,
  isAppError,
  toPublicAppError,
  type ResultEnvelope,
} from '@clipopo/shared';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { getServerHealth } from './health.js';

const TRACE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export interface ServerAppVariables {
  traceId: string;
  reqLogger: LoggerPort;
}

export type ServerApp = Hono<{ Variables: ServerAppVariables }>;

function resolveTraceId(rawHeader: string | undefined): string {
  if (typeof rawHeader === 'string') {
    const trimmed = rawHeader.trim();
    if (TRACE_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

function toContentfulStatus(status: number): ContentfulStatusCode {
  switch (status) {
    case 400:
    case 401:
    case 403:
    case 404:
    case 409:
    case 429:
    case 500:
      return status;
    default:
      return 500;
  }
}

export function createServerApp(logger: LoggerPort): ServerApp {
  const app: ServerApp = new Hono<{ Variables: ServerAppVariables }>();

  app.use('*', async (c, next) => {
    const traceId = resolveTraceId(c.req.header('x-trace-id'));
    const startedAt = Date.now();
    const reqLogger = logger.child({
      traceId,
      method: c.req.method,
      url: c.req.path,
    });

    c.set('traceId', traceId);
    c.set('reqLogger', reqLogger);

    await next();

    c.header('x-trace-id', traceId);
    if (!c.error) {
      reqLogger.info('http request completed', {
        status: c.res.status,
        durationMs: Date.now() - startedAt,
      });
    }
  });

  app.get('/health', (c) => {
    const traceId = c.get('traceId');
    const health = getServerHealth();
    const payload: ResultEnvelope<typeof health> = {
      ok: true,
      traceId,
      value: health,
    };
    return c.json(payload, 200, { 'x-trace-id': traceId });
  });

  app.notFound((c) => {
    const traceId = c.get('traceId') ?? resolveTraceId(c.req.header('x-trace-id'));
    const reqLogger =
      c.get('reqLogger') ??
      logger.child({
        traceId,
        method: c.req.method,
        url: c.req.path,
      });
    const notFound = createAppError('NOT_FOUND', 'Route not found', { retryable: false });
    reqLogger.warn('http route not found', { status: 404 });
    const payload: ResultEnvelope<never> = {
      ok: false,
      traceId,
      error: toPublicAppError(notFound),
    };
    return c.json(payload, 404, { 'x-trace-id': traceId });
  });

  app.onError((error, c) => {
    const traceId = c.get('traceId') ?? resolveTraceId(c.req.header('x-trace-id'));
    const reqLogger =
      c.get('reqLogger') ??
      logger.child({
        traceId,
        method: c.req.method,
        url: c.req.path,
      });
    const publicError = toPublicAppError(error);
    const status = toContentfulStatus(httpStatusForErrorCode(publicError.code));

    if (isAppError(error)) {
      reqLogger.warn('http request failed with domain error', {
        status,
        code: error.code,
        cause: error.cause,
      });
    } else {
      reqLogger.error('http request failed unexpectedly', {
        status,
        error,
      });
    }

    const payload: ResultEnvelope<never> = {
      ok: false,
      traceId,
      error: publicError,
    };
    return c.json(payload, status, { 'x-trace-id': traceId });
  });

  return app;
}
