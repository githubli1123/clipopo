import { describe, expect, it } from 'vitest';
import {
  isAllowedCaptureNavigationUrl,
  isAllowedClipSubresourceUrl,
  isSafeExternalUrl,
} from './capturer-security.js';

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

describe('isAllowedCaptureNavigationUrl', () => {
  it('allows only public http(s) on main frame and blocks custom schemes and about/blob', () => {
    expect(isAllowedCaptureNavigationUrl('https://www.douyin.com/video/123', true)).toBe(true);
    expect(isAllowedCaptureNavigationUrl('http://93.184.216.34/', true)).toBe(true);
    const blocked = [
      'about:blank',
      'blob:https://www.douyin.com/abc',
      'bitbrowser://probe',
      'adspower://check',
      'douyin://video/123',
      'xhsdiscover://item/123',
      'zhihu://question/123',
      'file:///etc/passwd',
      'http://127.0.0.1:8787/',
      'invalid-url',
    ];
    for (const url of blocked) {
      expect(isAllowedCaptureNavigationUrl(url, true), url).toBe(false);
    }
  });

  it('allows about: and blob: on subframes while still blocking custom protocols and localhost', () => {
    expect(isAllowedCaptureNavigationUrl('https://www.douyin.com/embed', false)).toBe(true);
    expect(isAllowedCaptureNavigationUrl('about:blank', false)).toBe(true);
    expect(isAllowedCaptureNavigationUrl('about:srcdoc', false)).toBe(true);
    expect(isAllowedCaptureNavigationUrl('blob:https://www.douyin.com/abc', false)).toBe(true);
    const blocked = [
      'bitbrowser://probe',
      'adspower://check',
      'douyin://open',
      'xhsdiscover://item/123',
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>',
      'http://localhost:8787/',
    ];
    for (const url of blocked) {
      expect(isAllowedCaptureNavigationUrl(url, false), url).toBe(false);
    }
  });
});

describe('isAllowedClipSubresourceUrl', () => {
  it('allows public http(s)/ws(s) and browser-local blob/data/about URLs', () => {
    expect(isAllowedClipSubresourceUrl('https://cdn.example.com/v.mp4')).toBe(true);
    expect(isAllowedClipSubresourceUrl('wss://ws.example.com/socket')).toBe(true);
    expect(isAllowedClipSubresourceUrl('blob:https://www.douyin.com/uuid')).toBe(true);
    expect(isAllowedClipSubresourceUrl('data:image/png;base64,AA==')).toBe(true);
    expect(isAllowedClipSubresourceUrl('about:blank')).toBe(true);
  });

  it('blocks localhost/private-IP port scanning and custom protocols', () => {
    const blocked = [
      'http://127.0.0.1:54345/api',
      'ws://127.0.0.1:50325/',
      'http://localhost:8787/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'bitbrowser://probe',
      'file:///etc/passwd',
      'invalid-url',
    ];
    for (const url of blocked) {
      expect(isAllowedClipSubresourceUrl(url), url).toBe(false);
    }
  });
});
