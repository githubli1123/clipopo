// PLACEHOLDER (Day 0): Native node:http health endpoint only.
// REPLACE TRIGGER: Before adding the first real business route or auth middleware,
// replace this module with a formal HTTP framework (e.g. Hono/Fastify). Do NOT add more if/else routes here.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { LoggerPort } from '@clipopo/core';
import {
  createAppError,
  httpStatusForErrorCode,
  isAppError,
  toPublicAppError,
  type ResultEnvelope,
} from '@clipopo/shared';
import { getServerHealth } from './health.js';

const TRACE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

function resolveTraceId(req: IncomingMessage): string {
  const header = req.headers['x-trace-id'];
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (TRACE_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

function sendJson<T>(
  res: ServerResponse,
  statusCode: number,
  traceId: string,
  payload: ResultEnvelope<T>,
): void {
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'x-trace-id': traceId,
  });
  res.end(JSON.stringify(payload));
}

export function createRequestHandler(logger: LoggerPort) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const traceId = resolveTraceId(req);
    const startedAt = Date.now();
    const reqLogger = logger.child({
      traceId,
      method: req.method ?? 'UNKNOWN',
      url: req.url ?? '/',
    });

    try {
      if (req.method === 'GET' && req.url === '/health') {
        const health = getServerHealth();
        sendJson(res, 200, traceId, { ok: true, traceId, value: health });
        reqLogger.info('http request completed', {
          status: 200,
          durationMs: Date.now() - startedAt,
        });
        return;
      }

      const notFound = createAppError('NOT_FOUND', 'Route not found', { retryable: false });
      sendJson(res, httpStatusForErrorCode(notFound.code), traceId, {
        ok: false,
        traceId,
        error: toPublicAppError(notFound),
      });
      reqLogger.warn('http route not found', {
        status: 404,
        durationMs: Date.now() - startedAt,
      });
    } catch (error: unknown) {
      const publicError = toPublicAppError(error);
      const status = httpStatusForErrorCode(publicError.code);
      if (isAppError(error)) {
        reqLogger.warn('http request failed with domain error', {
          status,
          durationMs: Date.now() - startedAt,
          code: error.code,
          cause: error.cause,
        });
      } else {
        reqLogger.error('http request failed unexpectedly', {
          status,
          durationMs: Date.now() - startedAt,
          error,
        });
      }
      sendJson(res, status, traceId, { ok: false, traceId, error: publicError });
    }
  };
}
