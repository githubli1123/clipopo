import { describe, expect, it } from 'vitest';
import { isSafeExternalUrl } from './capturer-security.js';

describe('isSafeExternalUrl', () => {
  it('allows public http and https URLs', () => {
    expect(isSafeExternalUrl('https://example.com/article?id=1')).toBe(true);
    expect(isSafeExternalUrl('http://93.184.216.34/pic.png')).toBe(true);
    expect(isSafeExternalUrl('https://[2606:4700:4700::1111]/logo.svg')).toBe(true);
  });

  it('rejects non-http(s) schemes and malformed URLs', () => {
    expect(isSafeExternalUrl('')).toBe(false);
    expect(isSafeExternalUrl('not-a-url')).toBe(false);
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalUrl('clipopo-blob://abc123')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('data:image/png;base64,AA==')).toBe(false);
  });

  it('rejects localhost, internal domains, loopback, and private/metadata IPs', () => {
    const blocked = [
      'http://localhost:8787/health',
      'http://sub.localhost/test',
      'http://service.local/api',
      'http://metadata.internal/token',
      'http://127.0.0.1:8787/',
      'http://127.0.1.1/test',
      'http://0.0.0.0/',
      'http://2130706433/',
      'http://10.0.0.1/secret',
      'http://172.16.0.5/secret',
      'http://192.168.1.10/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]:8787/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
      'http://[fc00::1]/',
      'http://[fe80::1]/',
    ];
    for (const url of blocked) {
      expect(isSafeExternalUrl(url), url).toBe(false);
    }
  });
});
