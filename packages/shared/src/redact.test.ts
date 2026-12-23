import { describe, expect, it } from 'vitest';
import {
  extractSafeDomain,
  sanitizeDiagnosticHtml,
  sanitizeDiagnosticUrl,
  sanitizeLogFields,
} from './redact.js';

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

  it('sanitizes sensitive URL query params and credentials while keeping safe params', () => {
    const cleaned = sanitizeDiagnosticUrl(
      'https://user:pass@www.xiaohongshu.com/explore/123?xsec_token=secret123456&page=2&sig=abcdef',
    );
    expect(cleaned).not.toContain('user:pass');
    expect(cleaned).not.toContain('secret123456');
    expect(cleaned).not.toContain('abcdef');
    expect(cleaned).toContain('page=2');
    expect(cleaned).toContain('xsec_token=%5BREDACTED%3Alen%3D12%5D');
    expect(extractSafeDomain('https://MP.Weixin.QQ.com/s/abc')).toBe('mp.weixin.qq.com');
  });

  it('scrubs inline media data URIs, input values, and csrf meta tags from HTML', () => {
    const bigBase64 = 'A'.repeat(2000);
    const html = `<html><head><meta name="csrf-token" content="live-csrf-123"></head><body><input type="password" value="hunter2"/><img src="data:image/png;base64,${bigBase64}"/><p>Hello</p></body></html>`;
    const scrubbed = sanitizeDiagnosticHtml(html);
    expect(scrubbed).not.toContain('live-csrf-123');
    expect(scrubbed).not.toContain('hunter2');
    expect(scrubbed).not.toContain(bigBase64);
    expect(scrubbed).toContain('data:[stripped-inline-media]');
    expect(scrubbed).toContain('<p>Hello</p>');
  });
});
