import { user } from '../sync/test-device.js';
import { testDocumentWriter } from '../test-document-writer.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { createAppError, err, ok } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestLocalStore } from '../db/test-local-store.js';
import { CasBlobStore } from '../storage/cas-blob-store.js';
import type { FfmpegService } from './ffmpeg-service.js';
import { LocalVideoImporter } from './local-video-importer.js';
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

describe('LocalVideoImporter', () => {
  let rootDir = '';
  let localStore: TestLocalStore;
  let casStore: CasBlobStore;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-video-import-'));
    localStore = new TestLocalStore(':memory:');
    localStore.setAuthSession(user('alice'));
    casStore = new CasBlobStore(join(rootDir, 'blobs'), localStore);
  });

  afterEach(async () => {
    localStore.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  it('stops after probing a long file when the user declines, before any archive or write', async () => {
    const filePath = join(rootDir, 'long.mp4');
    await writeFile(filePath, Buffer.from('long-movie'));
    const ingest = vi.spyOn(casStore, 'ingest');
    const confirmDuration = vi.fn().mockResolvedValue(false);
    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService: {
        probeMedia: vi
          .fn()
          .mockResolvedValue(ok({ durationSec: 7201, hasVideo: true, hasAudio: true })),
      } as unknown as FfmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
    });
    await expect(
      importer.importLocalFile({ taskId: 'long', filePath }, { confirmDuration }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN', message: '未确认长视频导入' },
    });
    expect(confirmDuration).toHaveBeenCalledExactlyOnceWith(7201);
    expect(ingest).not.toHaveBeenCalled();
    expect(localStore.listDocuments()).toEqual([]);
    expect(localStore.listAllBlobs()).toEqual([]);
  });

  it('streams local video into CAS, extracts cover frame, and creates video_note', async () => {
    const videoFile = join(rootDir, 'demo-talk.mp4');
    await writeFile(videoFile, Buffer.from('fake-mp4-video-content'));

    const ffmpegService = {
      probeMedia: vi.fn().mockResolvedValue(
        ok({
          durationSec: 125.4,
          width: 1920,
          height: 1080,
          hasVideo: true,
          hasAudio: true,
        }),
      ),
      extractCoverFrame: vi.fn().mockImplementation(async (_inPath: string, outPath: string) => {
        await writeFile(outPath, Buffer.from('fake-jpeg-cover'));
        return ok(outPath);
      }),
      extractKeyframeAt: vi.fn().mockResolvedValue(err(createAppError('NOT_FOUND', 'skip'))),
    } as unknown as FfmpegService;

    const write = vi.spyOn(localStore, 'createDocument');
    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
    });

    const res = await importer.importLocalFile({
      taskId: 'job-1',
      filePath: videoFile,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.kind).toBe('video_note');
    expect(res.value.title).toBe('demo-talk');
    expect(res.value.clipRule).toBe('video:local');
    expect(res.value.contentMd).toContain('![demo-talk](media://v1)');
    expect(res.value.contentMd).toContain('时长：02:05');
    expect(res.value.mediaManifest).toHaveLength(1);
    const asset = res.value.mediaManifest[0];
    expect(asset?.kind).toBe('video');
    expect(asset?.status).toBe('local');
    expect(asset?.archiveState).toBe('archived');
    expect(asset?.durationSec).toBe(125.4);
    expect(asset?.width).toBe(1920);
    expect(asset?.blobHash).toBeTruthy();
    expect(asset?.posterBlobHash).toBeTruthy();
    expect(res.value.assetHashes).toHaveLength(2);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('degrades gracefully when ffprobe and ffmpeg are unavailable', async () => {
    const videoFile = join(rootDir, 'raw-clip.webm');
    await writeFile(videoFile, Buffer.from('fake-webm-bytes'));

    const ffmpegService = {
      probeMedia: vi.fn().mockResolvedValue(err(createAppError('NOT_FOUND', 'no ffprobe'))),
      extractCoverFrame: vi.fn().mockResolvedValue(err(createAppError('NOT_FOUND', 'no ffmpeg'))),
    } as unknown as FfmpegService;

    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
    });

    const res = await importer.importLocalFile({
      taskId: 'job-2',
      filePath: videoFile,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.kind).toBe('video_note');
    expect(res.value.mediaManifest[0]?.blobHash).toBeTruthy();
    expect(res.value.mediaManifest[0]?.posterBlobHash).toBeNull();
    expect(res.value.assetHashes).toHaveLength(1);
  });

  it('rejects unsupported non-media file extensions', async () => {
    const txtFile = join(rootDir, 'notes.txt');
    await writeFile(txtFile, 'not a video');

    const ffmpegService = {
      probeMedia: vi.fn(),
      extractCoverFrame: vi.fn(),
    } as unknown as FfmpegService;

    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService,
      logger: createNoopLogger(),
    });

    const res = await importer.importLocalFile({ taskId: 'job-3', filePath: txtFile });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('INVALID_INPUT');
    }
  });

  it('uses existing sidecar subtitles with their real timestamps', async () => {
    const videoFile = join(rootDir, 'lesson.mp4');
    await writeFile(videoFile, Buffer.from('lesson-video-bytes'));
    await writeFile(
      join(rootDir, 'lesson.zh.srt'),
      `1\n00:00:10,000 --> 00:00:14,000\n今天讲架构分层\n\n2\n00:01:05,000 --> 00:01:10,000\n第二部分看实践\n`,
    );
    const transcriptCache = new VideoTranscriptCache(localStore);
    const extractKeyframeAt = vi
      .fn()
      .mockImplementation(async (_inPath: string, _sec: number, outPath: string) => {
        await writeFile(outPath, Buffer.from('kf-bytes'));
        return ok(outPath);
      });
    const ffmpegService = {
      probeMedia: vi
        .fn()
        .mockResolvedValue(
          ok({ durationSec: 120, width: 1280, height: 720, hasVideo: true, hasAudio: true }),
        ),
      extractCoverFrame: vi.fn().mockImplementation(async (_in: string, out: string) => {
        await writeFile(out, Buffer.from('cover-bytes'));
        return ok(out);
      }),
      extractKeyframeAt,
      extractEmbeddedSubtitle: vi.fn(),
    } as unknown as FfmpegService;
    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      transcriptCache,
    });

    const res = await importer.importLocalFile({ taskId: 'loc-srt', filePath: videoFile });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(extractKeyframeAt).not.toHaveBeenCalled();
    expect(res.value.contentMd).toContain('[01:05](#t=65) 第二部分看实践');
    expect(res.value.contentMd).toContain('[00:10](#t=10) 今天讲架构分层');
  });

  it('extracts embedded subtitle stream when no sidecar file exists', async () => {
    const videoFile = join(rootDir, 'embedded.mkv');
    await writeFile(videoFile, Buffer.from('mkv-bytes'));
    const transcriptCache = new VideoTranscriptCache(localStore);
    const extractEmbeddedSubtitle = vi
      .fn()
      .mockImplementation(async (_in: string, _idx: number, outVtt: string) => {
        await writeFile(
          outVtt,
          `WEBVTT\n\n00:00:03.000 --> 00:00:06.000\n内嵌中文字幕\n\n00:00:10.000 --> 00:00:12.000\n第二句\n`,
        );
        return ok(outVtt);
      });
    const ffmpegService = {
      probeMedia: vi.fn().mockResolvedValue(
        ok({
          durationSec: 60,
          hasVideo: true,
          hasAudio: true,
          subtitleStreams: [{ index: 2, codecName: 'subrip', language: 'chi' }],
        }),
      ),
      extractCoverFrame: vi.fn().mockResolvedValue(err(createAppError('NOT_FOUND', 'skip'))),
      extractKeyframeAt: vi.fn(),
      extractEmbeddedSubtitle,
    } as unknown as FfmpegService;
    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      transcriptCache,
    });

    const res = await importer.importLocalFile({ taskId: 'loc-emb', filePath: videoFile });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(extractEmbeddedSubtitle).toHaveBeenCalledWith(
      videoFile,
      2,
      expect.stringContaining('loc-emb-embedded.vtt'),
      expect.any(AbortSignal),
    );
    expect(res.value.contentMd).toContain('内嵌中文字幕');
  });

  it('shows an explicit empty subtitle timeline and real frame previews when no captions exist', async () => {
    const videoFile = join(rootDir, 'raw-talk.mp4');
    await writeFile(videoFile, Buffer.from('raw-talk-bytes'));
    const transcriptCache = new VideoTranscriptCache(localStore);
    const extractKeyframeAt = vi
      .fn()
      .mockImplementation(async (_in: string, sec: number, out: string) => {
        await writeFile(out, Buffer.from(`frame-${String(sec)}`));
        return ok(out);
      });
    const ffmpegService = {
      probeMedia: vi
        .fn()
        .mockResolvedValue(ok({ durationSec: 200, hasVideo: true, hasAudio: true })),
      extractCoverFrame: vi.fn().mockResolvedValue(err(createAppError('NOT_FOUND', 'skip'))),
      extractKeyframeAt,
      extractEmbeddedSubtitle: vi.fn(),
    } as unknown as FfmpegService;
    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      transcriptCache,
    });

    const res = await importer.importLocalFile({ taskId: 'loc-no-subtitles', filePath: videoFile });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(extractKeyframeAt).toHaveBeenCalledTimes(4);
    expect(res.value.contentMd).toContain('## 画面预览');
    expect(res.value.contentMd).toContain('未找到可用的外挂或内嵌字幕');
    expect(res.value.contentMd).not.toContain('[00:00](#t=0)');
  });
});
