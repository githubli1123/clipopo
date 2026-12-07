import { describe, expect, it } from 'vitest';
import { sanitizeLogFields } from './redact.js';

describe('sanitizeLogFields', () => {
  it('hard-redacts passwords, secrets, and content fields', () => {
    const result = sanitizeLogFields({
      password: 'my-secret-password',
      privateKey: 'abc',
      content: 'very private note body',
      rawBody: '{"a":1}',
      okField: 'hello',
    });

    expect(result).toEqual({
      password: '[REDACTED]',
      privateKey: '[REDACTED]',
      content: '[REDACTED]',
      rawBody: '[REDACTED]',
      okField: 'hello',
    });
  });

  it('preserves length and last 4 chars for long traceable auth fields', () => {
    const result = sanitizeLogFields({
      authorization: 'Bearer abcdefghijklmnop1234',
      apiKey: 'shortkey',
      token: '0123456789abcdef9999',
    });

    expect(result).toEqual({
      authorization: '[REDACTED:len=20,tail=1234]',
      apiKey: '[REDACTED:len=8]',
      token: '[REDACTED:len=20,tail=9999]',
    });
  });

  it('truncates long strings and handles circular references and errors safely', () => {
    const circular: Record<string, unknown> = {
      longText: 'x'.repeat(600),
      err: new Error('boom'),
    };
    circular['self'] = circular;

    const sanitized = sanitizeLogFields(circular) as Record<string, unknown>;
    expect(String(sanitized['longText'])).toContain('...[truncated,len=600]');
    expect(sanitized['self']).toBe('[Circular]');
    expect((sanitized['err'] as Record<string, unknown>)['message']).toBe('boom');
  });

  it('preserves Error.stack and stack fields up to 4000 chars before truncating', () => {
    const mediumStack = 'frame\n'.repeat(250); // 1500 chars
    const hugeStack = 'frame\n'.repeat(800); // 4800 chars
    const errWithMediumStack = new Error('medium');
    errWithMediumStack.stack = mediumStack;
    const errWithHugeStack = new Error('huge');
    errWithHugeStack.stack = hugeStack;

    const sanitized = sanitizeLogFields({
      mediumErr: errWithMediumStack,
      hugeErr: errWithHugeStack,
      stack: mediumStack,
      componentStack: hugeStack,
      normalText: 'z'.repeat(1500),
    }) as Record<string, unknown>;

    expect((sanitized['mediumErr'] as Record<string, unknown>)['stack']).toBe(mediumStack);
    expect(String((sanitized['hugeErr'] as Record<string, unknown>)['stack'])).toContain(
      '...[truncated,len=4800]',
    );
    expect(sanitized['stack']).toBe(mediumStack);
    expect(String(sanitized['componentStack'])).toContain('...[truncated,len=4800]');
    expect(String(sanitized['normalText'])).toContain('...[truncated,len=1500]');
  });
});
