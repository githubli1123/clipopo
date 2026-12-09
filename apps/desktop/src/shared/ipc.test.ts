import { describe, expect, it } from 'vitest';
import { ClientErrorReportSchema, EmptyIpcInputSchema, parseAckEnvelope } from './ipc.js';

describe('@clipopo/desktop shared IPC contracts', () => {
  it('validates EmptyIpcInputSchema strictly as undefined', () => {
    expect(EmptyIpcInputSchema.safeParse(undefined).success).toBe(true);
    expect(EmptyIpcInputSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('validates ClientErrorReportSchema and Ack envelopes', () => {
    expect(
      ClientErrorReportSchema.safeParse({
        source: 'window-error',
        message: 'boom',
      }).success,
    ).toBe(true);

    expect(
      ClientErrorReportSchema.safeParse({
        source: 'unknown-source',
        message: '',
      }).success,
    ).toBe(false);

    const okAck = parseAckEnvelope({
      ok: true,
      traceId: 'trace-123',
      value: { accepted: true },
    });
    expect(okAck.ok).toBe(true);

    const errAck = parseAckEnvelope({
      ok: false,
      traceId: 'trace-456',
      error: { code: 'INVALID_INPUT', message: 'bad payload', retryable: false },
    });
    expect(errAck.ok).toBe(false);
  });
});
