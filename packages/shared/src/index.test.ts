import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createAppError,
  createResultEnvelopeSchema,
  err,
  httpStatusForErrorCode,
  ok,
  parseSystemHealth,
  parseSystemHealthEnvelope,
  resolveEffectiveSyncPolicy,
  toPublicAppError,
} from './index.js';

describe('@clipopo/shared', () => {
  it('resolves inherited sync policy against type defaults', () => {
    expect(resolveEffectiveSyncPolicy('inherit', 'local_only')).toBe('local_only');
    expect(resolveEffectiveSyncPolicy('inherit', 'cloud_sync')).toBe('cloud_sync');
    expect(resolveEffectiveSyncPolicy('cloud_sync', 'local_only')).toBe('cloud_sync');
    expect(resolveEffectiveSyncPolicy('local_only', 'cloud_sync')).toBe('local_only');
  });

  it('constructs ok, err, and strips cause in public error conversion', () => {
    expect(ok(42)).toEqual({ ok: true, value: 42 });
    const failure = err(
      createAppError('NOT_FOUND', 'missing', {
        retryable: false,
        cause: new Error('secret sql path'),
      }),
    );
    expect(failure.ok).toBe(false);
    if (!failure.ok) {
      expect(failure.error.code).toBe('NOT_FOUND');
      expect(toPublicAppError(failure.error)).toEqual({
        code: 'NOT_FOUND',
        message: 'missing',
        retryable: false,
      });
    }
    expect(toPublicAppError(new Error('unexpected'))).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Internal error',
      retryable: false,
    });
    expect(httpStatusForErrorCode('CONFLICT')).toBe(409);
    expect(httpStatusForErrorCode('RATE_LIMITED')).toBe(429);
  });

  it('validates SystemHealth payloads and ResultEnvelope at runtime with Zod', () => {
    const valid = parseSystemHealth({
      status: 'ok',
      platform: 'desktop',
      timestamp: '2026-12-07T00:00:00.000Z',
      coreVersion: '0.0.0-day0',
    });
    expect(valid.platform).toBe('desktop');

    const okEnvelope = parseSystemHealthEnvelope({
      ok: true,
      traceId: 'trace-123',
      value: valid,
    });
    expect(okEnvelope.ok).toBe(true);

    const CustomEnvelopeSchema = createResultEnvelopeSchema(z.object({ count: z.number() }));
    const errEnvelope = CustomEnvelopeSchema.parse({
      ok: false,
      traceId: 'trace-456',
      error: { code: 'INVALID_INPUT', message: 'bad payload', retryable: false },
    });
    expect(errEnvelope.ok).toBe(false);

    expect(() =>
      parseSystemHealth({
        status: 'fail',
        platform: 'desktop',
        timestamp: '',
        coreVersion: '0.0.0',
      }),
    ).toThrow();
  });
});
