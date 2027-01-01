import { user } from '../sync/test-device.js';
import { testDocumentWriter } from '../test-document-writer.js';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { createAppError, err, ok, VideoClipSettingsSchema, type MediaAsset } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestLocalStore } from '../db/test-local-store.js';
import { CasBlobStore } from '../storage/cas-blob-store.js';
import { RemoteVideoRunner } from './remote-video-runner.js';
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

describe('RemoteVideoRunner', () => {
  let rootDir = '';
  let localStore: TestLocalStore;
  let casStore: CasBlobStore;
  let transcriptCache: VideoTranscriptCache;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-remote-video-'));
    localStore = new TestLocalStore(':memory:');
    localStore.setAuthSession(user('alice'));
    casStore = new CasBlobStore(join(rootDir, 'blobs'), localStore);
    transcriptCache = new VideoTranscriptCache(localStore);
  });

  afterEach(async () => {
    localStore.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  describe('standalone preview frames', () => {
    const url = 'https://www.youtube.com/watch?v=preview';
    const tempDir = () => join(rootDir, 'tmp');
    afterEach(() => {
      vi.restoreAllMocks();
    });

    function setup(preset = 'notes_only') {
      const dumpMetadata = vi
        .fn()
        .mockResolvedValue(ok({ id: 'preview', title: 'Demo', durationSec: 60 }));
      const downloadSubtitles = vi.fn().mockResolvedValue(ok(null));
      const downloadVideo = vi.fn(async () => {
        const path = join(rootDir, 'preview.mp4');
        await writeFile(path, 'video');
        return ok(path);
      });
      const captureViaBrowser = vi.fn();
      const extractKeyframeAt = vi.fn(async (path: string, sec: number, output: string) => {
        const source = await readFile(path, 'utf8');
        await writeFile(output, source + String(sec));
        return ok(output);
      });
      const runner = new RemoteVideoRunner({
        localStore,
        casStore,
        documents: testDocumentWriter(localStore),
        ytDlp: { dumpMetadata, downloadSubtitles, downloadVideo },
        ffmpegService: { extractKeyframeAt, extractEmbeddedSubtitle: vi.fn(), probeMedia: vi.fn() },
        captureViaBrowser,
        imageFetcher: { fetchImage: vi.fn() },
        transcriptCache,
        settingsStore: {
          getSettings: () =>
            VideoClipSettingsSchema.parse({
              preset,
              safetyValves: { maxAutoArchiveBytes: 100, maxAutoArchiveDurationSec: 60 },
            }),
          getProxyUrl: () => '',
        },
        logger: createNoopLogger(),
        tempDir: tempDir(),
        exportNetscapeCookies: () => Promise.resolve(null),
      });
      return {
        runner,
        dumpMetadata,
        downloadSubtitles,
        downloadVideo,
        captureViaBrowser,
        extractKeyframeAt,
      };
    }

    it('requests fresh subtitles for a lease instead of using a previous capture', async () => {
      const { runner, downloadSubtitles } = setup();
      transcriptCache.set({
        sourceKey: 'youtube:preview',
        sourceType: 'platform_subtitle',
        language: 'zh',
        segments: [{ startSec: 0, endSec: 3, text: '旧字幕' }],
      });
      const segments = [{ startSec: 1, endSec: 4, text: '新字幕' }];
      downloadSubtitles.mockResolvedValue(ok({ language: 'zh', segments }));
      const result = await runner.collectForLease(
        'recapture',
        url,
        new AbortController().signal,
        false,
      );
      expect(result).toMatchObject({ ok: true, value: { segments } });
      expect(downloadSubtitles).toHaveBeenCalledOnce();
      expect(localStore.listDocuments()).toEqual([]);
    });

    it('rejects queued local full reparse of a server video before touching the source or cached material', async () => {
      const { runner, dumpMetadata, captureViaBrowser } = setup();
      const sourceUrl = 'https://xhslink.com/o/6EqXuKxKzON';
      const old = localStore.createDocument({
        kind: 'video_note',
        sourceUrl,
        clipRule: 'video:xiaohongshu',
        title: '原视频',
        contentMd: '## 原帖说明\n\n> 原始说明\n\n## Pro 视频总结\n\n原始总结',
        mediaManifest: [
          { id: 'v1', kind: 'video', provider: 'xiaohongshu', sourceUrl, status: 'remote_only' },
        ],
      });
      const remove = vi.spyOn(transcriptCache, 'remove');
      const result = await runner.regenerateVideoNote({
        taskId: 'old-task',
        docId: old.id,
        reparseMode: 'full_reparse',
        targetMode: 'overwrite',
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'INVALID_INPUT', retryable: false },
      });
      expect(dumpMetadata).not.toHaveBeenCalled();
      expect(captureViaBrowser).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(localStore.getDocument(old.id)?.contentMd).toBe(old.contentMd);
    });

    it('captures frames for a lease without storing the source in notes_only', async () => {
      const { runner, downloadVideo } = setup();
      const result = await runner.collectForLease(
        'preview',
        url,
        new AbortController().signal,
        false,
      );
      expect(result).toMatchObject({
        ok: true,
        value: {
          asset: { archiveState: 'metadata_only', status: 'remote_only', blobHash: null },
          segments: [],
          frames: [{ startSec: 6 }, { startSec: 22 }, { startSec: 38 }, { startSec: 54 }],
        },
      });
      expect(downloadVideo).toHaveBeenCalledWith(
        url,
        tempDir(),
        expect.any(String),
        '720p',
        expect.objectContaining({ maxFilesizeBytes: 100 }),
      );
      expect(localStore.listAllBlobs().map((b) => b.mimeType)).toEqual(
        Array<string>(4).fill('image/jpeg'),
      );
      expect(await readdir(rootDir)).not.toContain('preview.mp4');
      expect(await readdir(tempDir())).toEqual([]);
    });

    it('uses the main video in the verified post without visiting the short link again', async () => {
      const { runner, captureViaBrowser, dumpMetadata, downloadVideo } = setup();
      const short = 'https://xhslink.com/o/6EqXuKxKzON';
      const post = {
        id: 'm1',
        kind: 'video',
        provider: 'xiaohongshu',
        sourceUrl: 'https://cdn.example.org/main.mp4',
        title: '主视频',
        durationSec: 60,
        status: 'remote_only',
      } as const;
      const fetchStream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('video'));
      const signal = new AbortController().signal;
      const paused = await runner.collectForLease('post', short, signal, false, {
        ...post,
        durationSec: 7201,
      });
      expect(paused).toEqual({ ok: true, value: { durationSec: 7201 } });
      expect(fetchStream).not.toHaveBeenCalled();
      const result = await runner.collectForLease('post', short, signal, false, post);
      expect(result).toMatchObject({
        ok: true,
        value: {
          asset: { provider: 'xiaohongshu', sourceUrl: short, title: '主视频' },
          frames: [{ startSec: 6 }, { startSec: 22 }, { startSec: 38 }, { startSec: 54 }],
        },
      });
      expect(fetchStream).toHaveBeenCalledOnce();
      expect(fetchStream).toHaveBeenCalledWith(post.sourceUrl, expect.anything());
      expect(captureViaBrowser).not.toHaveBeenCalled();
      expect(dumpMetadata).not.toHaveBeenCalled();
      expect(downloadVideo).not.toHaveBeenCalled();
    });

    it('uses the archived video for previews even when platform subtitles are available', async () => {
      const { runner, downloadVideo, downloadSubtitles } = setup('full_archive');
      const segments = [{ startSec: 1, endSec: 3, text: '字幕' }];
      downloadSubtitles.mockResolvedValue(ok({ language: 'zh', segments }));
      const result = await runner.collectForLease(
        'preview',
        url,
        new AbortController().signal,
        false,
      );
      expect(result).toMatchObject({
        ok: true,
        value: {
          asset: { archiveState: 'archived' },
          segments,
          frames: [{ startSec: 6 }, { startSec: 22 }, { startSec: 38 }, { startSec: 54 }],
        },
      });
      expect(result.ok && 'asset' in result.value && result.value.asset.blobHash).toMatch(
        /^[a-f0-9]{64}$/,
      );
      expect(downloadVideo).toHaveBeenCalledOnce();
    });

    it('stops a captured stream at the byte limit and reports the download failure', async () => {
      const { runner, captureViaBrowser, extractKeyframeAt } = setup();
      const finalUrl = 'https://www.douyin.com/video/123';
      captureViaBrowser.mockResolvedValue(
        ok({
          finalUrl,
          title: 'Demo',
          durationSec: 60,
          headers: {},
          directVideoUrl: 'https://cdn.example.com/clip.mp4',
        }),
      );
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array(101)));
      const result = await runner.collectForLease(
        'preview',
        finalUrl,
        new AbortController().signal,
        false,
      );
      expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
      expect(extractKeyframeAt).not.toHaveBeenCalled();
      expect(localStore.listAllBlobs()).toEqual([]);
      expect(await readdir(tempDir())).toEqual([]);
    });

    it('takes only the captured video track and discards it after clipping', async () => {
      const { runner, captureViaBrowser, downloadVideo } = setup();
      const finalUrl = 'https://www.douyin.com/video/123';
      const videoUrl = 'https://cdn.example.com/track.mp4';
      captureViaBrowser.mockResolvedValue(
        ok({
          finalUrl,
          title: 'Demo',
          durationSec: 60,
          headers: {},
          dashPair: { videoUrl, audioUrl: 'https://cdn.example.com/audio.m4a' },
        }),
      );
      const fetchStream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('video'));
      const result = await runner.clipVideoUrl({ taskId: 'preview', url: finalUrl });
      expect(fetchStream).toHaveBeenCalledOnce();
      expect(fetchStream).toHaveBeenCalledWith(videoUrl, expect.anything());
      expect(downloadVideo).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        ok: true,
        value: {
          mediaManifest: [{ blobHash: null }],
        },
      });
      expect(result.ok && result.value.contentMd).toContain('## 画面预览');
      expect(await readdir(tempDir())).toEqual([]);
    });

    it.each([
      { preset: 'notes_only', durationSec: 60, filesizeApprox: 100, captions: true },
      { preset: 'notes_only', durationSec: 61, filesizeApprox: 100, captions: false },
      { preset: 'notes_only', durationSec: 60, filesizeApprox: 101, captions: false },
      { preset: 'notes_only', durationSec: undefined, filesizeApprox: 100, captions: false },
      { preset: 'lightweight', durationSec: 60, filesizeApprox: 100, captions: false },
    ])(
      'skips unnecessary or disallowed downloads ($preset, $durationSec, $filesizeApprox, $captions)',
      async ({ preset, durationSec, filesizeApprox, captions }) => {
        const { runner, dumpMetadata, downloadVideo, downloadSubtitles } = setup(preset);
        dumpMetadata.mockResolvedValue(
          ok({ id: 'preview', title: 'Demo', durationSec, filesizeApprox }),
        );
        if (captions)
          downloadSubtitles.mockResolvedValue(
            ok({ language: 'zh', segments: [{ startSec: 0, endSec: 2, text: '字幕' }] }),
          );
        const result = await runner.clipVideoUrl({ taskId: 'preview', url });
        expect(result.ok).toBe(true);
        expect(downloadVideo).not.toHaveBeenCalled();
      },
    );

    it('deletes the temporary original when canceled during frame extraction', async () => {
      const { runner, extractKeyframeAt } = setup();
      const cancel = new AbortController();
      extractKeyframeAt.mockImplementationOnce(async (_path, _sec, output) => {
        await writeFile(output, 'frame');
        cancel.abort();
        return ok(output);
      });
      const result = await runner.collectForLease('preview', url, cancel.signal, false);
      expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      expect(localStore.listAllBlobs()).toEqual([]);
      expect(await readdir(rootDir)).not.toContain('preview.mp4');
      expect(await readdir(tempDir())).toEqual([]);
    });
  });

  it('clips standalone video URL in lightweight mode without downloading source video', async () => {
    const downloadVideo = vi.fn();
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi.fn().mockResolvedValue(
          ok({
            id: 'abc123',
            title: 'Light Talk',
            uploader: 'Host',
            durationSec: 120,
            thumbnailUrl: 'https://img.example.com/thumb.jpg',
            webpageUrl: 'https://www.youtube.com/watch?v=abc123',
          }),
        ),
        downloadSubtitles: vi.fn().mockResolvedValue(
          ok({
            language: 'en',
            segments: [{ startSec: 15, endSec: 25, text: 'Hello world' }],
          }),
        ),
        downloadVideo,
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn().mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'skip'))),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: {
        fetchImage: vi.fn().mockResolvedValue({
          data: new Uint8Array([1, 2, 3]),
          mimeType: 'image/jpeg',
        }),
      },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'lightweight' }),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const res = await runner.clipVideoUrl({
      taskId: 'task-light',
      url: 'https://www.youtube.com/watch?v=abc123',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(downloadVideo).not.toHaveBeenCalled();
    expect(res.value.kind).toBe('video_note');
    expect(res.value.clipRule).toBe('video:youtube');
    expect(res.value.contentMd).toContain('[00:15](#t=15) Hello world');
    expect(res.value.mediaManifest[0]?.archiveState).toBe('metadata_only');
    expect(res.value.mediaManifest[0]?.blobHash).toBeNull();
    expect(res.value.mediaManifest[0]?.posterBlobHash).toBeTruthy();
  });

  it('ignores late subtitles after the signed-in account changes', async () => {
    const documents = testDocumentWriter(localStore);
    const create = vi.spyOn(documents, 'create');
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents,
      ytDlp: {
        dumpMetadata: vi.fn().mockResolvedValue(ok({ id: 'late', title: 'Late video' })),
        downloadSubtitles: vi.fn().mockImplementation(() => {
          localStore.setAuthSession(user('bob'));
          return Promise.resolve(
            ok({ language: 'zh', segments: [{ startSec: 0, endSec: 1, text: '旧账号字幕' }] }),
          );
        }),
        downloadVideo: vi.fn(),
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn(),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn() },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'lightweight' }),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: rootDir,
      exportNetscapeCookies: () => Promise.resolve(null),
    });
    const result = await runner.clipVideoUrl({
      taskId: 'late',
      url: 'https://www.youtube.com/watch?v=late',
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(create).not.toHaveBeenCalled();
    expect(transcriptCache.getStats().count).toBe(0);
  });

  it('archives video and preserves the platform subtitle timeline in full_archive mode', async () => {
    const fakeVideoPath = join(rootDir, 'dl.mp4');
    await writeFile(fakeVideoPath, Buffer.from('mp4-bytes'));

    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi.fn().mockResolvedValue(
          ok({
            id: 'vid-full',
            title: 'Full Archive Talk',
            durationSec: 180,
            webpageUrl: 'https://www.youtube.com/watch?v=vid-full',
          }),
        ),
        downloadSubtitles: vi.fn().mockResolvedValue(
          ok({
            language: 'en',
            segments: [{ startSec: 15, endSec: 20, text: 'Architecture diagram' }],
          }),
        ),
        downloadVideo: vi.fn().mockResolvedValue(ok(fakeVideoPath)),
      },
      ffmpegService: {
        extractKeyframeAt: vi
          .fn()
          .mockImplementation(async (_inPath: string, _sec: number, outPath: string) => {
            await writeFile(outPath, Buffer.from('kf-jpeg'));
            return ok(outPath);
          }),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn().mockResolvedValue(null) },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'full_archive' }),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const res = await runner.clipVideoUrl({
      taskId: 'task-full',
      url: 'https://www.youtube.com/watch?v=vid-full',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.mediaManifest[0]?.archiveState).toBe('archived');
    expect(res.value.mediaManifest[0]?.blobHash).toBeTruthy();
    expect(res.value.contentMd).toContain('[00:15](#t=15) Architecture diagram');
    expect(res.value.contentMd).toContain('## 画面预览');
    expect(res.value.contentMd).toContain('[02:42](#t=162)');
    // The four identical test frames share one stored image alongside the movie.
    expect(res.value.assetHashes).toHaveLength(2);
  });

  it.each([3600, 7201])(
    'checks long-video consent independently of download limits (%i s)',
    async (seconds) => {
      const downloadVideo = vi.fn();
      const runner = new RemoteVideoRunner({
        localStore,
        casStore,
        documents: testDocumentWriter(localStore),
        ytDlp: {
          dumpMetadata: vi.fn().mockResolvedValue(
            ok({
              id: 'long-1',
              title: 'Very Long Lecture',
              durationSec: seconds,
            }),
          ),
          downloadSubtitles: vi.fn().mockResolvedValue(ok(null)),
          downloadVideo,
        },
        ffmpegService: {
          extractKeyframeAt: vi
            .fn()
            .mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'skip'))),
          extractEmbeddedSubtitle: vi.fn(),
          probeMedia: vi.fn(),
        },
        imageFetcher: { fetchImage: vi.fn().mockResolvedValue(null) },
        transcriptCache,
        settingsStore: {
          getSettings: () => VideoClipSettingsSchema.parse({ preset: 'full_archive' }),
          getProxyUrl: () => '',
        },
        logger: createNoopLogger(),
        tempDir: join(rootDir, 'tmp'),
        exportNetscapeCookies: () => Promise.resolve(null),
        getCookieHeader: () => Promise.resolve(''),
      });

      const task = { taskId: 'task-long', url: 'https://vimeo.com/123456' };
      const confirmDuration = vi.fn().mockResolvedValue(true);
      if (seconds > 7200) {
        const result = await runner.collectForLease(
          task.taskId,
          task.url,
          new AbortController().signal,
          false,
        );
        expect(result).toEqual(ok({ durationSec: seconds }));
        expect(
          (await runner.clipVideoUrl(task, { confirmDuration: () => Promise.resolve(false) })).ok,
        ).toBe(false);
      }
      const res = await runner.clipVideoUrl(task, { confirmDuration });
      expect(confirmDuration).toHaveBeenCalledTimes(seconds > 7200 ? 1 : 0);

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(downloadVideo).not.toHaveBeenCalled();
      expect(res.value.mediaManifest[0]?.archiveState).toBe('needs_confirm');
    },
  );

  it.each([
    { preset: 'full_archive', forceArchive: false },
    { preset: 'lightweight', forceArchive: true },
    { preset: 'notes_only', forceArchive: false },
  ] as const)(
    'archives article assets without reading subtitles or changing the body ($preset, force=$forceArchive)',
    async ({ preset, forceArchive }) => {
      const doc = localStore.createDocument({
        kind: 'article_clip',
        title: 'Tutorial',
        contentMd: 'Article\n\n![demo](media://m1)',
        sourceUrl: 'https://blog.example.com/post',
        mediaManifest: [
          {
            id: 'm1',
            kind: 'video',
            sourceUrl: 'https://cdn.example.com/a.mp4',
            status: 'remote_only',
          },
        ],
      });
      const path = join(rootDir, 'demo.mp4');
      await writeFile(path, Buffer.from('video'));
      const downloadSubtitles = vi.fn().mockResolvedValue(
        ok({
          language: 'en',
          segments: [{ startSec: 0, endSec: 1, text: 'Should not be read' }],
        }),
      );
      const downloadVideo = vi.fn().mockResolvedValue(ok(path));
      const runner = new RemoteVideoRunner({
        localStore,
        casStore,
        documents: testDocumentWriter(localStore),
        transcriptCache,
        ytDlp: {
          dumpMetadata: vi.fn().mockResolvedValue(
            ok({
              id: 'a',
              title: 'Demo',
              durationSec: 42,
              thumbnailUrl: 'https://cdn.example.com/poster.jpg',
            }),
          ),
          downloadSubtitles,
          downloadVideo,
        },
        ffmpegService: {
          extractKeyframeAt: vi.fn(),
          extractEmbeddedSubtitle: vi.fn(),
          probeMedia: vi.fn(),
        },
        imageFetcher: {
          fetchImage: vi
            .fn()
            .mockResolvedValue({ data: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' }),
        },
        settingsStore: {
          getSettings: () => VideoClipSettingsSchema.parse({ preset }),
          getProxyUrl: () => '',
        },
        logger: createNoopLogger(),
        tempDir: rootDir,
        exportNetscapeCookies: () => Promise.resolve(null),
      });
      const result = await runner.backfillEmbeddedVideo({
        taskId: 'article',
        docId: doc.id,
        mediaId: 'm1',
        forceArchive,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(downloadSubtitles).not.toHaveBeenCalled();
      expect(result.value.contentMd).toBe(doc.contentMd);
      expect(result.value.mediaManifest[0]?.posterBlobHash).toBeTruthy();
      expect(result.value.mediaManifest[0]?.durationSec).toBe(42);
      expect(downloadVideo).toHaveBeenCalledTimes(preset === 'notes_only' ? 0 : 1);
      expect(result.value.mediaManifest[0]?.archiveState).toBe(
        preset === 'notes_only' ? 'metadata_only' : 'archived',
      );
    },
  );

  it('guards multi-video articles with needs_confirm, supports forceArchive idempotently, and isolates DRM failure', async () => {
    const fakeVideoPath = join(rootDir, 'emb.mp4');
    await writeFile(fakeVideoPath, Buffer.from('emb-bytes'));
    const mkEmbed = (id: string, url: string): MediaAsset => ({
      id,
      kind: 'embed',
      provider: 'youtube',
      sourceUrl: url,
      title: `Embed ${id}`,
      role: 'content',
      archiveState: 'metadata_only',
      blobHash: null,
      status: 'remote_only',
    });
    const article = localStore.createDocument({
      kind: 'article_clip',
      title: 'Multi Video Post',
      contentMd: 'Intro\n\n![v1](media://m1)\n![v2](media://m2)\n![v3](media://m3)',
      sourceUrl: 'https://blog.example.com/post',
      mediaManifest: [
        mkEmbed('m1', 'https://www.youtube.com/watch?v=1'),
        mkEmbed('m2', 'https://www.youtube.com/watch?v=2'),
        mkEmbed('m3', 'https://www.youtube.com/watch?v=3'),
      ],
    });

    const dumpMetadata = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: '1', title: 'Embed m1', durationSec: 60 }))
      .mockResolvedValueOnce(ok({ id: '1', title: 'Embed m1', durationSec: 60 }))
      .mockResolvedValueOnce(ok({ id: '1', title: 'Embed m1', durationSec: 60 }))
      .mockResolvedValueOnce(err(createAppError('INTERNAL_ERROR', 'DRM protected')));

    const download = vi.fn().mockResolvedValue(ok(fakeVideoPath));
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata,
        downloadSubtitles: vi
          .fn()
          .mockResolvedValue(
            ok({ language: 'en', segments: [{ startSec: 5, endSec: 10, text: 'Hi' }] }),
          ),
        downloadVideo: download,
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn().mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'skip'))),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn().mockResolvedValue(null) },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'full_archive' }),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const r1 = await runner.backfillEmbeddedVideo({
      taskId: 'b1',
      docId: article.id,
      mediaId: 'm1',
    });
    expect(r1.ok && r1.value.mediaManifest[0]?.archiveState).toBe('needs_confirm');

    const r2 = await runner.backfillEmbeddedVideo({
      taskId: 'b2',
      docId: article.id,
      mediaId: 'm1',
      forceArchive: true,
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.value.mediaManifest[0]?.archiveState).toBe('archived');
    expect(r2.value.contentMd).toBe(article.contentMd);

    await writeFile(fakeVideoPath, Buffer.from('emb-bytes'));
    const r3 = await runner.backfillEmbeddedVideo({
      taskId: 'b3',
      docId: article.id,
      mediaId: 'm1',
      forceArchive: true,
    });
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.value.contentMd).toBe(article.contentMd);

    const r4 = await runner.backfillEmbeddedVideo({
      taskId: 'b4',
      docId: article.id,
      mediaId: 'm2',
    });
    expect(r4.ok).toBe(true);
    if (!r4.ok) return;
    expect(r4.value.mediaManifest[1]?.archiveState).toBe('failed');
    expect(r4.value.contentMd).toContain('Intro');
    const failure = createAppError('INTERNAL_ERROR', 'probe failed', { retryable: true });
    dumpMetadata.mockResolvedValueOnce(err(failure));
    const manual = { taskId: 'b5', docId: article.id, mediaId: 'm3', forceArchive: true };
    expect(await runner.backfillEmbeddedVideo(manual)).toEqual(err(failure));
    expect(localStore.getDocument(article.id)?.mediaManifest[2]?.archiveState).toBe('failed');
    dumpMetadata.mockResolvedValueOnce(ok({ id: '3', title: 'm3', durationSec: 10 }));
    const dlFailure = createAppError('INTERNAL_ERROR', 'download 403', { retryable: true });
    download.mockResolvedValueOnce(err(dlFailure));
    expect(await runner.backfillEmbeddedVideo(manual)).toEqual(err(dlFailure));
    expect(localStore.getDocument(article.id)?.contentMd).toBe(article.contentMd);
  });

  it('releases archived remote video while preserving poster and notes, and rejects local:// release', async () => {
    const vHash = 'a'.repeat(64);
    const pHash = 'b'.repeat(64);
    const remoteDoc = localStore.createDocument({
      kind: 'video_note',
      title: 'Remote Video',
      contentMd: '![v](media://v1)\n\nNotes stay here',
      assetHashes: [vHash, pHash],
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          sourceUrl: 'https://www.youtube.com/watch?v=rel1',
          blobHash: vHash,
          posterBlobHash: pHash,
          status: 'local',
          archiveState: 'archived',
        },
      ],
    });

    const localDoc = localStore.createDocument({
      kind: 'video_note',
      title: 'Local Video',
      contentMd: '![v](media://v1)',
      assetHashes: [vHash],
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          sourceUrl: 'local://clip.mp4',
          blobHash: vHash,
          status: 'local',
          archiveState: 'archived',
        },
      ],
    });

    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi.fn(),
        downloadSubtitles: vi.fn(),
        downloadVideo: vi.fn(),
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn().mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'skip'))),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn() },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
    });

    const released = await runner.releaseArchivedVideo({
      docId: remoteDoc.id,
      mediaId: 'v1',
      action: 'cloud',
      expectedHash: vHash,
    });
    expect(released.ok).toBe(true);
    if (!released.ok) return;
    expect(released.value.mediaManifest[0]?.blobHash).toBeNull();
    expect(released.value.mediaManifest[0]?.status).toBe('remote_only');
    expect(released.value.mediaManifest[0]?.archiveState).toBe('metadata_only');
    expect(released.value.mediaManifest[0]?.posterBlobHash).toBe(pHash);
    expect(released.value.assetHashes).toEqual([pHash]);
    expect(released.value.contentMd).toContain('Notes stay here');

    const refused = await runner.releaseArchivedVideo({
      docId: localDoc.id,
      mediaId: 'v1',
      action: 'cloud',
      expectedHash: vHash,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe('INVALID_INPUT');
    }
  });

  it('regenerates video_note using cached transcript and archived CAS blob and protects concurrent edits', async () => {
    const ingestedVideo = await casStore.ingest({
      kind: 'byte_stream',
      mimeType: 'video/mp4',
      stream: (async function* () {
        await Promise.resolve();
        yield Buffer.from('archived-mp4-bytes');
      })(),
    });
    expect(ingestedVideo.ok).toBe(true);
    if (!ingestedVideo.ok) return;
    const vHash = ingestedVideo.value.hash;

    transcriptCache.set({
      sourceKey: `media:${vHash}`,
      sourceType: 'platform_subtitle',
      language: 'zh',
      segments: [
        { startSec: 12, endSec: 20, text: '缓存中的第一段字幕' },
        { startSec: 60, endSec: 70, text: '缓存中的第二段字幕' },
      ],
    });
    const doc = localStore.createDocument({
      kind: 'video_note',
      title: 'Cached Talk',
      contentMd: 'old content',
      assetHashes: [vHash],
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          sourceUrl: 'local://cached.mp4',
          blobHash: vHash,
          durationSec: 120,
          status: 'local',
          archiveState: 'archived',
        },
      ],
    });

    const extractKeyframeAt = vi.fn();
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi.fn(),
        downloadSubtitles: vi.fn(),
        downloadVideo: vi.fn(),
      },
      ffmpegService: {
        extractKeyframeAt,
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn() },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
    });

    const res = await runner.regenerateVideoNote({
      taskId: 'regen-1',
      docId: doc.id,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.id).not.toBe(doc.id);
    expect(res.value.assetHashes).toContain(vHash);
    expect(localStore.getDocument(doc.id)).toEqual(doc);
    expect(res.value.contentMd).toContain('[00:12](#t=12) 缓存中的第一段字幕');
    expect(res.value.contentMd).toContain('[01:00](#t=60) 缓存中的第二段字幕');
    expect(extractKeyframeAt).not.toHaveBeenCalled();

    const pending = runner.regenerateVideoNote({ taskId: 'regen-race', docId: doc.id });
    localStore.updateDocument(doc.id, { contentMd: '手写批注' });
    const concurrent = await pending;
    expect(concurrent.ok).toBe(false);
    expect(localStore.listDocuments()).toHaveLength(2);
    expect(localStore.getDocument(doc.id)?.contentMd).toBe('手写批注');
  });

  it('probes missing durationSec on regenerateVideoNote, backfills manifest, and extracts preview frames', async () => {
    const ingestedVideo = await casStore.ingest({
      kind: 'byte_stream',
      mimeType: 'video/mp4',
      stream: (async function* () {
        await Promise.resolve();
        yield Buffer.from('legacy-mp4-bytes');
      })(),
    });
    expect(ingestedVideo.ok).toBe(true);
    if (!ingestedVideo.ok) return;
    const vHash = ingestedVideo.value.hash;

    const doc = localStore.createDocument({
      kind: 'video_note',
      title: 'Legacy Video',
      contentMd: 'old',
      assetHashes: [vHash],
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          sourceUrl: 'local://video.mp4',
          blobHash: vHash,
          status: 'local',
          archiveState: 'archived',
        },
      ],
    });

    const extractKeyframeAt = vi
      .fn()
      .mockImplementation(async (_in: string, sec: number, out: string) => {
        await writeFile(out, Buffer.from(`pv-${String(sec)}`));
        return ok(out);
      });
    const probeMedia = vi
      .fn()
      .mockResolvedValue(ok({ durationSec: 212, hasVideo: true, hasAudio: false }));

    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi.fn(),
        downloadSubtitles: vi.fn(),
        downloadVideo: vi.fn(),
      },
      ffmpegService: {
        extractKeyframeAt,
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia,
      },
      imageFetcher: { fetchImage: vi.fn() },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
    });

    const res = await runner.regenerateVideoNote({ taskId: 'regen-dur', docId: doc.id });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(probeMedia).toHaveBeenCalledTimes(1);
    expect(res.value.mediaManifest[0]?.durationSec).toBe(212);
    expect(res.value.contentMd).toContain('## 画面预览');
    expect(res.value.contentMd).toContain('未找到可用的内嵌字幕');
    expect(extractKeyframeAt).toHaveBeenCalledTimes(4);
  });

  it('preserves the missing embedded subtitle diagnostic when remote fallback in regenerateVideoNote fails', async () => {
    const ingestedVideo = await casStore.ingest({
      kind: 'byte_stream',
      mimeType: 'video/mp4',
      stream: (async function* () {
        await Promise.resolve();
        yield Buffer.from('silent-douyin-bytes');
      })(),
    });
    expect(ingestedVideo.ok).toBe(true);
    if (!ingestedVideo.ok) return;
    const vHash = ingestedVideo.value.hash;

    const doc = localStore.createDocument({
      kind: 'video_note',
      title: 'Silent Douyin',
      contentMd: 'old',
      assetHashes: [vHash],
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          provider: 'douyin',
          sourceUrl: 'https://www.douyin.com/video/7675710487983639859',
          blobHash: vHash,
          durationSec: 90,
          status: 'local',
          archiveState: 'archived',
        },
      ],
    });

    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi.fn(),
        downloadSubtitles: vi
          .fn()
          .mockResolvedValue(err(createAppError('INTERNAL_ERROR', '该视频需要登录凭证'))),
        downloadVideo: vi.fn(),
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn().mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'skip'))),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi
          .fn()
          .mockResolvedValue(ok({ durationSec: 90, hasVideo: true, hasAudio: false })),
      },
      imageFetcher: { fetchImage: vi.fn() },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const res = await runner.regenerateVideoNote({ taskId: 'regen-diag', docId: doc.id });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.message).toContain('未找到可用的内嵌字幕');
    expect(res.error.message).toContain('该视频需要登录凭证');
    expect(localStore.listDocuments()).toEqual([doc]);
  });

  it('replaces placeholder video_note markdown instead of appending details block on forceArchive, and updates assetHashes', async () => {
    const fakeVideoPath = join(rootDir, 'vn-archive.mp4');
    await writeFile(fakeVideoPath, Buffer.from('vn-mp4-bytes'));
    const videoDoc = localStore.createDocument({
      kind: 'video_note',
      title: 'Placeholder Note',
      contentMd:
        '![Placeholder Note](media://v1)\n\n> 时长：14:00\n> 转写来源：暂无字幕\n\n## 字幕与时间轴\n\n暂无可用字幕或转写内容。（原因：网络异常）',
      sourceUrl: 'https://www.bilibili.com/video/BV1test',
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          provider: 'bilibili',
          sourceUrl: 'https://www.bilibili.com/video/BV1test',
          title: 'Placeholder Note',
          role: 'content',
          archiveState: 'metadata_only',
          blobHash: null,
          status: 'remote_only',
        },
      ],
    });

    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi
          .fn()
          .mockResolvedValue(ok({ id: 'BV1test', title: 'Placeholder Note', durationSec: 840 })),
        downloadSubtitles: vi.fn().mockResolvedValue(
          ok({
            language: 'zh',
            segments: [{ startSec: 10, endSec: 20, text: '补全的字幕内容' }],
          }),
        ),
        downloadVideo: vi.fn().mockResolvedValue(ok(fakeVideoPath)),
      },
      ffmpegService: {
        extractKeyframeAt: vi
          .fn()
          .mockImplementation(async (_in: string, _sec: number, out: string) => {
            await writeFile(out, Buffer.from('vn-kf'));
            return ok(out);
          }),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn().mockResolvedValue(null) },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'lightweight' }),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const res = await runner.backfillEmbeddedVideo({
      taskId: 'vn-arch-1',
      docId: videoDoc.id,
      mediaId: 'v1',
      forceArchive: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.mediaManifest[0]?.archiveState).toBe('archived');
    expect(res.value.mediaManifest[0]?.blobHash).toBeTruthy();
    expect(res.value.contentMd).toContain('[00:10](#t=10) 补全的字幕内容');
    expect(res.value.contentMd).not.toContain('转写来源：暂无字幕');
    expect(res.value.contentMd).not.toContain('<summary>视频笔记与字幕：');
    expect(res.value.assetHashes).toContain(res.value.mediaManifest[0]?.blobHash);
    expect(res.value.assetHashes).toHaveLength(1);
    expect(
      transcriptCache.get(`media:${res.value.mediaManifest[0]?.blobHash ?? ''}`)?.segments,
    ).toHaveLength(1);
  });

  it('archives standalone video_note that already has notes without re-fetching subtitles or modifying markdown', async () => {
    const fakeVideoPath = join(rootDir, 'vn-only-arch.mp4');
    await writeFile(fakeVideoPath, Buffer.from('vn-only-bytes'));
    const existingMd =
      '![Existing Note](media://v1)\n\n> 时长：02:00\n> 转写来源：暂无字幕\n\n## 字幕与时间轴\n\n暂无可用字幕或转写内容。\n\n已有笔记内容。';
    const videoDoc = localStore.createDocument({
      kind: 'video_note',
      title: 'Existing Note',
      contentMd: existingMd,
      sourceUrl: 'https://www.youtube.com/watch?v=done1',
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          provider: 'youtube',
          sourceUrl: 'https://www.youtube.com/watch?v=done1',
          title: 'Existing Note',
          role: 'content',
          archiveState: 'metadata_only',
          blobHash: null,
          status: 'remote_only',
        },
      ],
    });

    const downloadSubtitles = vi.fn();
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi
          .fn()
          .mockResolvedValue(ok({ id: 'done1', title: 'Existing Note', durationSec: 120 })),
        downloadSubtitles,
        downloadVideo: vi.fn().mockResolvedValue(ok(fakeVideoPath)),
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn().mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'skip'))),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn().mockResolvedValue(null) },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'lightweight' }),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const res = await runner.backfillEmbeddedVideo({
      taskId: 'vn-arch-2',
      docId: videoDoc.id,
      mediaId: 'v1',
      forceArchive: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(downloadSubtitles).not.toHaveBeenCalled();
    expect(res.value.contentMd).toBe(existingMd);
    expect(res.value.mediaManifest[0]?.archiveState).toBe('archived');
    expect(res.value.assetHashes).toEqual([res.value.mediaManifest[0]?.blobHash]);
  });

  it('reclaims ingested CAS blobs when clipVideoUrl throws before document commit', async () => {
    const fakeVideoPath = join(rootDir, 'throw-clip.mp4');
    await writeFile(fakeVideoPath, Buffer.from('throw-clip-bytes'));
    vi.spyOn(localStore, 'createDocument').mockImplementation(() => {
      throw new Error('disk full during commit');
    });

    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi.fn().mockResolvedValue(
          ok({
            id: 'throw-1',
            title: 'Throw Talk',
            durationSec: 60,
            thumbnailUrl: 'https://img.example.com/throw.jpg',
          }),
        ),
        downloadSubtitles: vi.fn().mockResolvedValue(ok(null)),
        downloadVideo: vi.fn().mockResolvedValue(ok(fakeVideoPath)),
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn().mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'skip'))),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: {
        fetchImage: vi.fn().mockResolvedValue({
          data: new Uint8Array([9, 8, 7]),
          mimeType: 'image/jpeg',
        }),
      },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'full_archive' }),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const res = await runner.clipVideoUrl({
      taskId: 't-throw-reclaim',
      url: 'https://www.youtube.com/watch?v=throw-1',
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.message).toContain('disk full during commit');
    }
    expect(localStore.listAllBlobs()).toEqual([]);
  });

  it('blocks private/internal URLs on clipVideoUrl and embedded backfill without invoking yt-dlp', async () => {
    const dumpMetadata = vi.fn();
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata,
        downloadSubtitles: vi.fn(),
        downloadVideo: vi.fn(),
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn(),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn() },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
    });

    const clipRes = await runner.clipVideoUrl({
      taskId: 't-ssrf',
      url: 'http://169.254.169.254/latest/meta-data/',
    });
    expect(clipRes.ok).toBe(false);

    const doc = localStore.createDocument({
      kind: 'article_clip',
      title: 'Evil Embed',
      contentMd: '![e](media://e1)',
      sourceUrl: 'https://evil.example.com/post',
      mediaManifest: [
        {
          id: 'e1',
          kind: 'embed',
          sourceUrl: 'http://10.0.0.5/internal-video.mp4',
          role: 'content',
          archiveState: 'metadata_only',
          blobHash: null,
          status: 'remote_only',
        },
      ],
    });
    const backRes = await runner.backfillEmbeddedVideo({
      taskId: 't-ssrf-emb',
      docId: doc.id,
      mediaId: 'e1',
    });
    expect(backRes.ok).toBe(true);
    if (backRes.ok) {
      expect(backRes.value.mediaManifest[0]?.archiveState).toBe('failed');
    }
    expect(dumpMetadata).not.toHaveBeenCalled();
  });

  it('merges backfill result onto latest doc without clobbering concurrent user edit or local attach', async () => {
    const attachedHash = 'c'.repeat(64);
    const doc = localStore.createDocument({
      kind: 'article_clip',
      title: 'Race Doc',
      contentMd: 'Original body\n\n![e](media://e1)',
      sourceUrl: 'https://blog.example.com/race',
      mediaManifest: [
        {
          id: 'e1',
          kind: 'embed',
          provider: 'youtube',
          sourceUrl: 'https://www.youtube.com/watch?v=race1',
          title: 'Race Video',
          role: 'content',
          archiveState: 'metadata_only',
          blobHash: null,
          status: 'remote_only',
        },
      ],
    });

    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi.fn().mockImplementation(() => {
          // Simulate concurrent user edit + local attach while metadata probe is running
          localStore.updateDocument(doc.id, {
            contentMd: 'Edited by user concurrently\n\n![e](media://e1)',
            mediaManifest: [
              {
                id: 'e1',
                kind: 'video',
                provider: 'youtube',
                sourceUrl: 'https://www.youtube.com/watch?v=race1',
                title: 'Race Video',
                role: 'content',
                archiveState: 'archived',
                blobHash: attachedHash,
                status: 'local',
              },
            ],
          });
          return Promise.resolve(ok({ id: 'race1', title: 'Race Video', durationSec: 90 }));
        }),
        downloadSubtitles: vi
          .fn()
          .mockResolvedValue(
            ok({ language: 'zh', segments: [{ startSec: 1, endSec: 5, text: '字幕内容' }] }),
          ),
        downloadVideo: vi.fn(),
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn().mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'skip'))),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn().mockResolvedValue(null) },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'notes_only' }),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const res = await runner.backfillEmbeddedVideo({
      taskId: 't-race',
      docId: doc.id,
      mediaId: 'e1',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.contentMd).toBe('Edited by user concurrently\n\n![e](media://e1)');
    expect(res.value.mediaManifest[0]?.blobHash).toBe(attachedHash);
    expect(res.value.mediaManifest[0]?.archiveState).toBe('archived');
    expect(res.value.assetHashes).toContain(attachedHash);
  });

  it('skips notes_only video download when duration or filesize exceeds safety valves', async () => {
    const downloadVideo = vi.fn();
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi.fn().mockResolvedValue(
          ok({
            id: 'huge-notes',
            title: 'Huge Lecture',
            durationSec: 7200,
            filesizeApprox: 900 * 1024 * 1024,
          }),
        ),
        downloadSubtitles: vi
          .fn()
          .mockResolvedValue(
            ok({ language: 'en', segments: [{ startSec: 1, endSec: 5, text: 'hello' }] }),
          ),
        downloadVideo,
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn().mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'skip'))),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn().mockResolvedValue(null) },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'notes_only' }),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const res = await runner.clipVideoUrl({
      taskId: 't-notes-valve',
      url: 'https://www.youtube.com/watch?v=huge-notes',
    });
    expect(res.ok).toBe(true);
    expect(downloadVideo).not.toHaveBeenCalled();
  });

  it('surfaces YouTube yt-dlp errors via onTrace without running L2 browser fallback or saving empty cards', async () => {
    const captureViaBrowser = vi.fn();
    const errorMessage =
      '视频元数据获取失败：当前网络环境触发了目标站点的安全验证或访问限制，请在「设置 → 浏览器与站点登录」登录该站点后重试，或检查当前网络连接配置';
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi
          .fn()
          .mockResolvedValue(err(createAppError('INTERNAL_ERROR', errorMessage))),
        downloadSubtitles: vi.fn(),
        downloadVideo: vi.fn(),
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn(),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn() },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getProxyUrl: () => '',
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
      captureViaBrowser,
    });

    const traces: Array<{ stage: string; method: string; detail: string }> = [];
    const res = await runner.clipVideoUrl(
      {
        taskId: 't-yt-fail',
        url: 'https://www.youtube.com/watch?v=HOWjHEr3j_w',
      },
      {
        onTrace: (stage, method, detail) => {
          traces.push({ stage, method, detail });
        },
      },
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.message).toBe(errorMessage);
    }
    expect(captureViaBrowser).not.toHaveBeenCalled();
    expect(localStore.listDocuments()).toHaveLength(0);
    expect(traces).toContainEqual({
      stage: 'probing',
      method: 'youtube_error',
      detail: errorMessage,
    });
  });
});
