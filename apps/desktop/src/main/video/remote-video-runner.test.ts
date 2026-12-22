import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LlmPort, LoggerPort } from '@clipopo/core';
import { createAppError, err, ok, VideoClipSettingsSchema, type MediaAsset } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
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
  let localStore: LocalStore;
  let casStore: CasBlobStore;
  let mdMirror: MdMirrorService;
  let transcriptCache: VideoTranscriptCache;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-remote-video-'));
    localStore = new LocalStore(':memory:');
    casStore = new CasBlobStore(join(rootDir, 'blobs'), localStore);
    mdMirror = { syncDocument: vi.fn().mockResolvedValue(undefined) } as unknown as MdMirrorService;
    transcriptCache = new VideoTranscriptCache(localStore.getDatabase());
  });

  afterEach(async () => {
    localStore.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  it('clips standalone video URL in lightweight mode without downloading source video', async () => {
    const downloadVideo = vi.fn();
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      mdMirror,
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
        downloadAudio: vi.fn(),
      },
      ffmpegService: { extractKeyframeAt: vi.fn() },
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
        getResolvedLlmConfig: () => null,
        getResolvedAsrConfig: () => null,
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const res = await runner.clipVideoUrl({
      taskId: 'task-light',
      url: 'https://www.youtube.com/watch?v=abc123',
      syncPolicy: 'local_only',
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

  it('archives video and replaces LLM [Screenshot-MM:SS] markers in full_archive mode', async () => {
    const fakeVideoPath = join(rootDir, 'dl.mp4');
    await writeFile(fakeVideoPath, Buffer.from('mp4-bytes'));
    const llm: LlmPort = {
      complete: vi.fn().mockResolvedValue(
        ok({
          content: '## Summary\n\nKey point at [00:15](#t=15).\n\n[Screenshot-00:15]',
          model: 'gpt-4o-mini',
        }),
      ),
    };

    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      mdMirror,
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
        downloadAudio: vi.fn(),
      },
      ffmpegService: {
        extractKeyframeAt: vi
          .fn()
          .mockImplementation(async (_inPath: string, _sec: number, outPath: string) => {
            await writeFile(outPath, Buffer.from('kf-jpeg'));
            return ok(outPath);
          }),
      },
      imageFetcher: { fetchImage: vi.fn().mockResolvedValue(null) },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'full_archive' }),
        getProxyUrl: () => '',
        getResolvedLlmConfig: () => ({
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini',
        }),
        getResolvedAsrConfig: () => null,
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
      createLlm: () => llm,
    });

    const res = await runner.clipVideoUrl({
      taskId: 'task-full',
      url: 'https://www.youtube.com/watch?v=vid-full',
      syncPolicy: 'local_only',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.mediaManifest[0]?.archiveState).toBe('archived');
    expect(res.value.mediaManifest[0]?.blobHash).toBeTruthy();
    expect(res.value.contentMd).not.toContain('[Screenshot-00:15]');
    expect(res.value.contentMd).toContain('![关键帧 00:15](blob://');
    expect(res.value.assetHashes).toHaveLength(2);
  });

  it('marks standalone video as needs_confirm when duration exceeds safety valve', async () => {
    const downloadVideo = vi.fn();
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      mdMirror,
      ytDlp: {
        dumpMetadata: vi.fn().mockResolvedValue(
          ok({
            id: 'long-1',
            title: 'Very Long Lecture',
            durationSec: 3600,
          }),
        ),
        downloadSubtitles: vi.fn().mockResolvedValue(ok(null)),
        downloadVideo,
        downloadAudio: vi.fn(),
      },
      ffmpegService: { extractKeyframeAt: vi.fn() },
      imageFetcher: { fetchImage: vi.fn().mockResolvedValue(null) },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'full_archive' }),
        getProxyUrl: () => '',
        getResolvedLlmConfig: () => null,
        getResolvedAsrConfig: () => null,
      },
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      exportNetscapeCookies: () => Promise.resolve(null),
      getCookieHeader: () => Promise.resolve(''),
    });

    const res = await runner.clipVideoUrl({
      taskId: 'task-long',
      url: 'https://vimeo.com/123456',
      syncPolicy: 'local_only',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(downloadVideo).not.toHaveBeenCalled();
    expect(res.value.mediaManifest[0]?.archiveState).toBe('needs_confirm');
  });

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
      syncPolicy: 'local_only',
    });

    const dumpMetadata = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: '1', title: 'Embed m1', durationSec: 60 }))
      .mockResolvedValueOnce(ok({ id: '1', title: 'Embed m1', durationSec: 60 }))
      .mockResolvedValueOnce(ok({ id: '1', title: 'Embed m1', durationSec: 60 }))
      .mockResolvedValueOnce(err(createAppError('INTERNAL_ERROR', 'DRM protected')));

    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      mdMirror,
      ytDlp: {
        dumpMetadata,
        downloadSubtitles: vi
          .fn()
          .mockResolvedValue(
            ok({ language: 'en', segments: [{ startSec: 5, endSec: 10, text: 'Hi' }] }),
          ),
        downloadVideo: vi.fn().mockResolvedValue(ok(fakeVideoPath)),
        downloadAudio: vi.fn(),
      },
      ffmpegService: { extractKeyframeAt: vi.fn() },
      imageFetcher: { fetchImage: vi.fn().mockResolvedValue(null) },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ preset: 'full_archive' }),
        getProxyUrl: () => '',
        getResolvedLlmConfig: () => null,
        getResolvedAsrConfig: () => null,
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
    expect(r2.value.contentMd).toContain('<summary>视频笔记与字幕：Embed m1</summary>');

    await writeFile(fakeVideoPath, Buffer.from('emb-bytes'));
    const r3 = await runner.backfillEmbeddedVideo({
      taskId: 'b3',
      docId: article.id,
      mediaId: 'm1',
      forceArchive: true,
    });
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    const occurrences =
      r3.value.contentMd.split('<summary>视频笔记与字幕：Embed m1</summary>').length - 1;
    expect(occurrences).toBe(1);

    const r4 = await runner.backfillEmbeddedVideo({
      taskId: 'b4',
      docId: article.id,
      mediaId: 'm2',
    });
    expect(r4.ok).toBe(true);
    if (!r4.ok) return;
    expect(r4.value.mediaManifest[1]?.archiveState).toBe('failed');
    expect(r4.value.contentMd).toContain('Intro');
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
      syncPolicy: 'local_only',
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
      syncPolicy: 'local_only',
    });

    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      mdMirror,
      ytDlp: {
        dumpMetadata: vi.fn(),
        downloadSubtitles: vi.fn(),
        downloadVideo: vi.fn(),
        downloadAudio: vi.fn(),
      },
      ffmpegService: { extractKeyframeAt: vi.fn() },
      imageFetcher: { fetchImage: vi.fn() },
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getProxyUrl: () => '',
        getResolvedLlmConfig: () => null,
        getResolvedAsrConfig: () => null,
      },
      logger: createNoopLogger(),
    });

    const released = await runner.releaseArchivedVideo({ docId: remoteDoc.id, mediaId: 'v1' });
    expect(released.ok).toBe(true);
    if (!released.ok) return;
    expect(released.value.mediaManifest[0]?.blobHash).toBeNull();
    expect(released.value.mediaManifest[0]?.status).toBe('remote_only');
    expect(released.value.mediaManifest[0]?.archiveState).toBe('metadata_only');
    expect(released.value.mediaManifest[0]?.posterBlobHash).toBe(pHash);
    expect(released.value.assetHashes).toEqual([pHash]);
    expect(released.value.contentMd).toContain('Notes stay here');

    const refused = await runner.releaseArchivedVideo({ docId: localDoc.id, mediaId: 'v1' });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe('INVALID_INPUT');
    }
  });
});
