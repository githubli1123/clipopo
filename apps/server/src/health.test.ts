import type { IncomingMessage, ServerResponse } from 'node:http';
import type { LoggerPort } from '@clipopo/core';
import { describe, expect, it } from 'vitest';
import { loadServerEnv } from './env.js';
import { getServerHealth } from './health.js';
import { createRequestHandler } from './http.js';

function createNoopLogger(): LoggerPort {
  const noop = (): void => {};
  return {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => createNoopLogger(),
  };
}

function invokeHandler(
  method: string,
  url: string,
  headers: Record<string, string> = {},
): { statusCode: number; headers: Record<string, string>; body: Record<string, unknown> } {
  const req = { method, url, headers } as unknown as IncomingMessage;
  let statusCode = 0;
  let resHeaders: Record<string, string> = {};
  let rawBody = '';

  const res = {
    writeHead(code: number, hdrs: Record<string, string>) {
      statusCode = code;
      resHeaders = hdrs;
    },
    end(chunk?: string) {
      rawBody = chunk ?? '';
    },
  } as unknown as ServerResponse;

  createRequestHandler(createNoopLogger())(req, res);
  return {
    statusCode,
    headers: resHeaders,
    body: JSON.parse(rawBody) as Record<string, unknown>,
  };
}

describe('@clipopo/server', () => {
  it('returns server health status via core builder', () => {
    const health = getServerHealth({
      nowIso: () => '2026-12-07T00:00:00.000Z',
      nowMs: () => 1796601600000,
    });

    expect(health.status).toBe('ok');
    expect(health.platform).toBe('server');
  });

  it('parses server env defaults and overrides with Zod', () => {
    expect(loadServerEnv({})).toEqual({ port: 8787, nodeEnv: 'development' });
    expect(loadServerEnv({ CLIPOPO_SERVER_PORT: '', NODE_ENV: '' })).toEqual({
      port: 8787,
      nodeEnv: 'development',
    });
    expect(loadServerEnv({ CLIPOPO_SERVER_PORT: '9000', NODE_ENV: 'production' })).toEqual({
      port: 9000,
      nodeEnv: 'production',
    });
  });

  it('returns unified envelope with echoed x-trace-id on /health and 404', () => {
    const okRes = invokeHandler('GET', '/health', { 'x-trace-id': 'trace_01.ab-CD' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers['x-trace-id']).toBe('trace_01.ab-CD');
    expect(okRes.body['ok']).toBe(true);
    expect(okRes.body['traceId']).toBe('trace_01.ab-CD');

    const invalidTraceRes = invokeHandler('GET', '/health', {
      'x-trace-id': 'bad trace/id\r\n',
    });
    expect(invalidTraceRes.statusCode).toBe(200);
    expect(invalidTraceRes.headers['x-trace-id']).not.toBe('bad trace/id\r\n');
    expect(invalidTraceRes.headers['x-trace-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const errRes = invokeHandler('GET', '/missing');
    expect(errRes.statusCode).toBe(404);
    expect(errRes.body['ok']).toBe(false);
    expect(typeof errRes.body['traceId']).toBe('string');
    expect(errRes.body['error']).toEqual({
      code: 'NOT_FOUND',
      message: 'Route not found',
      retryable: false,
    });
  });
});
