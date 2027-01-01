import { describe, expect, it } from 'vitest';
import { boundedMediaBody, inferMediaMimeType } from './clip-session.js';

describe('clip-session helpers', () => {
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
