import { user } from '../sync/test-device.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import { ok } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import { CasBlobStore } from '../storage/cas-blob-store.js';
import * as processRunner from './process-runner.js';
import { processCapturedVideoSource } from './remote-media-materializer.js';
import { VideoTranscriptCache } from './video-transcript-cache.js';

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

function createFakeFetch(bytes: Uint8Array): typeof fetch {
  return vi.fn(() => Promise.resolve(new Response(Buffer.from(bytes), { status: 200 })));
}

describe('processCapturedVideoSource', () => {
  let rootDir = '';
  let localStore: LocalStore;
  let casStore: CasBlobStore;
  let transcriptCache: VideoTranscriptCache;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-mat-'));
    localStore = new LocalStore(':memory:');
    localStore.setAuthSession(user('alice'));
    casStore = new CasBlobStore(join(rootDir, 'blobs'), localStore);
    transcriptCache = new VideoTranscriptCache(localStore);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    localStore.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  it('archives captured video when ffprobe confirms hasAudio=true', async () => {
    const traces: string[] = [];
    const res = await processCapturedVideoSource(
      {
        taskId: 't-ok',
        meta: {
          normalizedUrl: 'https://www.douyin.com/video/1',
          platform: 'douyin',
          title: 'Muxed Video',
          directVideoUrl: 'https://v26-web.douyinvod.com/muxed.mp4',
        },
        sourceKey: 'url:1',
        shouldArchive: true,
        onTrace: (_s, m) => traces.push(m),
      },
      {
        tempDir: join(rootDir, 'tmp'),
        casStore,
        ffmpegService: {
          probeMedia: vi
            .fn()
            .mockResolvedValue(ok({ hasVideo: true, hasAudio: true, durationSec: 90 })),
        },
        transcriptCache,
        logger: createNoopLogger(),
        fetchImpl: createFakeFetch(new Uint8Array([1, 2, 3, 4])),
      },
    );
    expect(res.archiveState).toBe('archived');
    expect(res.mediaBlobHash).toBeTruthy();
    expect(res.probed?.durationSec).toBe(90);
    expect(traces).toContain('l2_replay');
  });

  it('refuses archiving a silent video-only stream when no audio pair exists', async () => {
    const traces: string[] = [];
    const res = await processCapturedVideoSource(
      {
        taskId: 't-silent',
        meta: {
          normalizedUrl: 'https://www.douyin.com/video/2',
          platform: 'douyin',
          title: 'Silent Video',
          directVideoUrl: 'https://v26-web.douyinvod.com/video-only.mp4',
        },
        sourceKey: 'url:2',
        shouldArchive: true,
        onTrace: (_s, m) => traces.push(m),
      },
      {
        tempDir: join(rootDir, 'tmp'),
        casStore,
        ffmpegService: {
          probeMedia: vi
            .fn()
            .mockResolvedValue(ok({ hasVideo: true, hasAudio: false, durationSec: 90 })),
        },
        transcriptCache,
        logger: createNoopLogger(),
        fetchImpl: createFakeFetch(new Uint8Array([1, 2, 3, 4])),
      },
    );
    expect(res.archiveState).toBe('failed');
    expect(res.mediaBlobHash).toBeNull();
    expect(res.tempMediaPath).toBeNull();
    expect(traces).toContain('l2_no_audio');
    expect(res.transcript.diagnostic).toContain('不包含音轨');
  });

  it('rescues a video-only download by pairing directAudioUrl via ffmpeg remux', async () => {
    vi.spyOn(processRunner, 'runProcess').mockImplementation(async (opts) => {
      const outPath = opts.args[opts.args.length - 1];
      if (outPath) {
        await writeFile(outPath, Buffer.from('merged-mp4-bytes'));
      }
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false, aborted: false };
    });
    const probeMedia = vi
      .fn()
      .mockResolvedValueOnce(ok({ hasVideo: true, hasAudio: false, durationSec: 60 }))
      .mockResolvedValueOnce(ok({ hasVideo: true, hasAudio: true, durationSec: 60 }));
    const toolchain: ToolchainResolverPort = {
      resolveToolPath: vi.fn().mockResolvedValue(ok('ffmpeg')),
      isToolReady: vi.fn().mockResolvedValue(true),
      probeTool: vi.fn().mockResolvedValue({
        tool: 'ffmpeg',
        available: true,
        source: 'path',
        path: 'ffmpeg',
      }),
    };

    const res = await processCapturedVideoSource(
      {
        taskId: 't-rescue',
        meta: {
          normalizedUrl: 'https://www.douyin.com/video/3',
          platform: 'douyin',
          title: 'Rescued Video',
          directVideoUrl: 'https://v26-web.douyinvod.com/video-only.mp4',
          directAudioUrl: 'https://v26-web.douyinvod.com/audio.m4a',
        },
        sourceKey: 'url:3',
        shouldArchive: true,
      },
      {
        tempDir: join(rootDir, 'tmp'),
        casStore,
        ffmpegService: {
          probeMedia,
        },
        toolchain,
        transcriptCache,
        logger: createNoopLogger(),
        fetchImpl: createFakeFetch(new Uint8Array([5, 6, 7, 8])),
      },
    );
    expect(probeMedia).toHaveBeenCalledTimes(2);
    expect(res.archiveState).toBe('archived');
    expect(res.mediaBlobHash).toBeTruthy();
    expect(res.probed?.hasAudio).toBe(true);
  });

  it('uses captured subtitles without downloading any media for a lightweight note', async () => {
    const fetchImpl = vi.fn();
    const segments = [{ startSec: 2, endSec: 6, text: '浏览器字幕' }];
    const res = await processCapturedVideoSource(
      {
        taskId: 't-caption',
        meta: {
          normalizedUrl: 'https://www.douyin.com/video/4',
          platform: 'douyin',
          title: 'Captions',
          directVideoUrl: 'https://v26-web.douyinvod.com/muxed.mp4',
          capturedSubtitles: { language: 'zh', segments },
        },
        sourceKey: 'url:4',
        shouldArchive: false,
      },
      {
        tempDir: join(rootDir, 'tmp'),
        casStore,
        ffmpegService: { probeMedia: vi.fn() },
        transcriptCache,
        logger: createNoopLogger(),
        fetchImpl,
      },
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(res.archiveState).toBe('metadata_only');
    expect(res.transcript.segments).toEqual(segments);
    expect(transcriptCache.get('url:4')?.segments).toEqual(segments);
  });

  it('pairs video-only directVideoUrl with audio-only fallbackVideoUrls[0] via ffmpeg remux', async () => {
    const runSpy = vi.spyOn(processRunner, 'runProcess').mockImplementation(async (opts) => {
      const outPath = opts.args[opts.args.length - 1];
      if (outPath) {
        await writeFile(outPath, Buffer.from('merged-douyin-mp4'));
      }
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false, aborted: false };
    });
    const probeMedia = vi
      .fn()
      .mockResolvedValueOnce(ok({ hasVideo: true, hasAudio: false, durationSec: 90.73 }))
      .mockResolvedValueOnce(ok({ hasVideo: false, hasAudio: true, durationSec: 90.89 }))
      .mockResolvedValueOnce(ok({ hasVideo: true, hasAudio: true, durationSec: 90.89 }));
    const toolchain: ToolchainResolverPort = {
      resolveToolPath: vi.fn().mockResolvedValue(ok('ffmpeg')),
      isToolReady: vi.fn().mockResolvedValue(true),
      probeTool: vi.fn().mockResolvedValue({
        tool: 'ffmpeg',
        available: true,
        source: 'path',
        path: 'ffmpeg',
      }),
    };

    const res = await processCapturedVideoSource(
      {
        taskId: 't-dy-pair',
        meta: {
          normalizedUrl: 'https://www.douyin.com/video/7675710487983639859',
          platform: 'douyin',
          title: 'Douyin Paired',
          directVideoUrl: 'https://v26-web.douyinvod.com/track-v',
          fallbackVideoUrls: ['https://v26-web.douyinvod.com/track-a'],
        },
        sourceKey: 'url:dy-pair',
        shouldArchive: true,
      },
      {
        tempDir: join(rootDir, 'tmp'),
        casStore,
        ffmpegService: {
          probeMedia,
        },
        toolchain,
        transcriptCache,
        logger: createNoopLogger(),
        fetchImpl: createFakeFetch(new Uint8Array([1, 2, 3])),
      },
    );
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(probeMedia).toHaveBeenCalledTimes(3);
    expect(res.archiveState).toBe('archived');
    expect(res.mediaBlobHash).toBeTruthy();
    expect(res.probed?.hasVideo).toBe(true);
    expect(res.probed?.hasAudio).toBe(true);
  });

  it('never accepts audio-only first candidate; waits for video fallback and remuxes both', async () => {
    const runSpy = vi.spyOn(processRunner, 'runProcess').mockImplementation(async (opts) => {
      const outPath = opts.args[opts.args.length - 1];
      if (outPath) {
        await writeFile(outPath, Buffer.from('merged-reverse-mp4'));
      }
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false, aborted: false };
    });
    const probeMedia = vi
      .fn()
      .mockResolvedValueOnce(ok({ hasVideo: false, hasAudio: true, durationSec: 45.1 }))
      .mockResolvedValueOnce(ok({ hasVideo: true, hasAudio: false, durationSec: 45.0 }))
      .mockResolvedValueOnce(ok({ hasVideo: true, hasAudio: true, durationSec: 45.1 }));
    const toolchain: ToolchainResolverPort = {
      resolveToolPath: vi.fn().mockResolvedValue(ok('ffmpeg')),
      isToolReady: vi.fn().mockResolvedValue(true),
      probeTool: vi.fn().mockResolvedValue({
        tool: 'ffmpeg',
        available: true,
        source: 'path',
        path: 'ffmpeg',
      }),
    };

    const res = await processCapturedVideoSource(
      {
        taskId: 't-dy-reverse',
        meta: {
          normalizedUrl: 'https://www.douyin.com/video/7675710487983639859',
          platform: 'douyin',
          title: 'Douyin Reverse',
          directVideoUrl: 'https://v26-web.douyinvod.com/track-a',
          fallbackVideoUrls: ['https://v26-web.douyinvod.com/track-v'],
        },
        sourceKey: 'url:dy-rev',
        shouldArchive: true,
      },
      {
        tempDir: join(rootDir, 'tmp'),
        casStore,
        ffmpegService: {
          probeMedia,
        },
        toolchain,
        transcriptCache,
        logger: createNoopLogger(),
        fetchImpl: createFakeFetch(new Uint8Array([4, 5, 6])),
      },
    );
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(probeMedia).toHaveBeenCalledTimes(3);
    expect(res.archiveState).toBe('archived');
    expect(res.probed?.hasVideo).toBe(true);
    expect(res.probed?.hasAudio).toBe(true);
  });

  it('rejects audio-only capture as an incomplete video', async () => {
    const traces: string[] = [];
    const res = await processCapturedVideoSource(
      {
        taskId: 't-audio-only-opt-b',
        meta: {
          normalizedUrl: 'https://www.douyin.com/video/999',
          platform: 'douyin',
          title: 'Audio Only Fallback',
          directVideoUrl: 'https://v26-web.douyinvod.com/only-audio',
        },
        sourceKey: 'url:audio-only',
        shouldArchive: true,
        onTrace: (_s, m) => traces.push(m),
      },
      {
        tempDir: join(rootDir, 'tmp'),
        casStore,
        ffmpegService: {
          probeMedia: vi
            .fn()
            .mockResolvedValue(ok({ hasVideo: false, hasAudio: true, durationSec: 30 })),
        },
        transcriptCache,
        logger: createNoopLogger(),
        fetchImpl: createFakeFetch(new Uint8Array([7, 8, 9])),
      },
    );
    expect(res.archiveState).toBe('failed');
    expect(res.mediaBlobHash).toBeNull();
    expect(res.tempMediaPath).toBeNull();
    expect(traces).toContain('l2_audio_only');
    expect(res.transcript.source).toBe('none');
    expect(res.transcript.segments).toEqual([]);
    expect(res.transcript.diagnostic).toContain('仅捕获到纯音频流');
  });

  it('downgrades captured video download to needs_confirm when soft auto limit is exceeded', async () => {
    const res = await processCapturedVideoSource(
      {
        taskId: 't-soft-limit',
        meta: {
          normalizedUrl: 'https://www.douyin.com/video/12345',
          platform: 'douyin',
          title: 'Oversized Video',
          directVideoUrl: 'https://v26-web.douyinvod.com/huge.mp4',
        },
        sourceKey: 'url:huge',
        shouldArchive: true,
        maxDownloadBytes: 100,
        isSoftAutoLimit: true,
      },
      {
        tempDir: join(rootDir, 'tmp'),
        casStore,
        ffmpegService: {
          probeMedia: vi.fn(),
        },
        transcriptCache,
        logger: createNoopLogger(),
        fetchImpl: vi.fn(() =>
          Promise.resolve(
            new Response(new Uint8Array(200), {
              status: 200,
              headers: { 'content-length': '200' },
            }),
          ),
        ),
      },
    );
    expect(res.archiveState).toBe('needs_confirm');
    expect(res.mediaBlobHash).toBeNull();
  });
});
