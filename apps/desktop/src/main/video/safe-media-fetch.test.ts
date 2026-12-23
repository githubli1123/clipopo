import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeResponseBodyToFile } from './safe-media-fetch.js';
import { cleanupStaleVideoTempDir, cleanupTempFilesByPrefix } from './video-temp-cleanup.js';

function createNoopLogger(): LoggerPort {
  const logger: LoggerPort = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    fatal: () => undefined,
    child: () => logger,
  };
  return logger;
}

describe('safe-media-fetch & video-temp-cleanup', () => {
  let rootDir = '';

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-safe-fetch-'));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('streams response body chunks to disk cleanly', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4, 5, 6, 7]));
        controller.close();
      },
    });
    const outPath = join(rootDir, 'nested', 'out.mp4');
    const res = await writeResponseBodyToFile({
      resp: new Response(stream, { status: 200 }),
      outPath,
      maxBytes: 100,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.byteLength).toBe(7);
    expect([...(await readFile(outPath))]).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('rejects oversized content-length before writing to disk', async () => {
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        canceled = true;
      },
    });
    const outPath = join(rootDir, 'huge.mp4');
    const res = await writeResponseBodyToFile({
      resp: new Response(stream, {
        status: 200,
        headers: { 'content-length': '99999' },
      }),
      outPath,
      maxBytes: 1024,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.exceededMaxBytes).toBe(true);
    expect(canceled).toBe(true);
    expect(existsSync(outPath)).toBe(false);
  });

  it('aborts streaming write and removes partial file when actual bytes exceed cap', async () => {
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(6));
        controller.enqueue(new Uint8Array(6));
      },
      cancel() {
        canceled = true;
      },
    });
    const outPath = join(rootDir, 'overflow.mp4');
    const res = await writeResponseBodyToFile({
      resp: new Response(stream, { status: 200 }),
      outPath,
      maxBytes: 10,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.exceededMaxBytes).toBe(true);
    expect(canceled).toBe(true);
    expect(existsSync(outPath)).toBe(false);
  });

  it('cleans up temp files by prefix and clears stale temp dir on startup', async () => {
    await writeFile(join(rootDir, 'task-a-video.mp4.part'), 'p1');
    await writeFile(join(rootDir, 'task-a-video.ytdl'), 'p2');
    await writeFile(join(rootDir, 'task-b-video.mp4'), 'keep');

    await cleanupTempFilesByPrefix(rootDir, 'task-a-video');
    expect(existsSync(join(rootDir, 'task-a-video.mp4.part'))).toBe(false);
    expect(existsSync(join(rootDir, 'task-a-video.ytdl'))).toBe(false);
    expect(existsSync(join(rootDir, 'task-b-video.mp4'))).toBe(true);

    const removed = await cleanupStaleVideoTempDir(rootDir, createNoopLogger());
    expect(removed).toBe(1);
    expect(existsSync(join(rootDir, 'task-b-video.mp4'))).toBe(false);
  });
});
