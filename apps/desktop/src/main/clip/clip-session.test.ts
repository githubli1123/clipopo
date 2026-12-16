import { describe, expect, it } from 'vitest';
import { inferMediaMimeType, sanitizeElectronUserAgent } from './clip-session.js';

describe('clip-session helpers', () => {
  it('strips Electron and app tokens from default UA while preserving real Chrome version', () => {
    const raw =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @clipopo/desktop/0.0.0 Chrome/145.0.7632.0 Electron/45.6.1 Safari/537.36';
    expect(sanitizeElectronUserAgent(raw, '145.0.7632.0')).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.7632.0 Safari/537.36',
    );
  });

  it('constructs fallback Chrome UA when raw default UA is empty or missing Chrome token', () => {
    expect(sanitizeElectronUserAgent('', '145.0.0.0')).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
    );
  });

  it('infers image and LivePhoto video MIME types while rejecting HTML responses', () => {
    expect(
      inferMediaMimeType('image/jpeg; charset=utf-8', 'https://cdn.example.com/a', false),
    ).toBe('image/jpeg');
    expect(
      inferMediaMimeType('application/octet-stream', 'https://cdn.example.com/live.mp4?k=1', true),
    ).toBe('video/mp4');
    expect(
      inferMediaMimeType('application/octet-stream', 'https://cdn.example.com/live.mov', true),
    ).toBe('video/quicktime');
    expect(inferMediaMimeType('text/html', 'https://cdn.example.com/403', true)).toBeNull();
  });
});
