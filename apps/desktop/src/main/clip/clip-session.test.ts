import { describe, expect, it } from 'vitest';
import { boundedMediaBody, inferMediaMimeType, normalizeClipUserAgent } from './clip-session.js';

describe('clip-session helpers', () => {
  it('strips only the Clipopo app token and keeps the Electron UA self-consistent', () => {
    const raw =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @clipopo/desktop/0.0.0 Chrome/145.0.7632.0 Electron/45.6.1 Safari/537.36';
    expect(normalizeClipUserAgent(raw)).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.7632.0 Electron/45.6.1 Safari/537.36',
    );
  });

  it('leaves a UA without Clipopo tokens untouched', () => {
    const raw =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.7632.0 Electron/45.6.1 Safari/537.36';
    expect(normalizeClipUserAgent(raw)).toBe(raw);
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

it('enforces the limit on a body without content-length', async () => {
  const iterator = boundedMediaBody(
    new Response(new Uint8Array([1, 2])),
    1,
    new AbortController().signal,
  );
  await expect(iterator.next()).rejects.toThrow('过大');
});
it('does not treat an empty response as a video that needs size confirmation', async () => {
  for (const response of [new Response(), new Response('')]) {
    const body = boundedMediaBody(response, 1024, new AbortController().signal);
    await expect(body.next()).rejects.not.toBeInstanceOf(RangeError);
  }
});
