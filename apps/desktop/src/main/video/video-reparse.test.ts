import { user } from '../sync/test-device.js';
import { testDocumentWriter } from '../test-document-writer.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { createAppError, err, ok, VideoClipSettingsSchema } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestLocalStore } from '../db/test-local-store.js';
import { CasBlobStore } from '../storage/cas-blob-store.js';
import { RemoteVideoRunner } from './remote-video-runner.js';
import { VideoJobQueue } from './video-job-queue.js';
import { createKvVideoJobStore } from './video-job-store.js';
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

describe('Video re-parse (subtitles_only overwrite & full_reparse)', () => {
  let rootDir: string;
  let localStore: TestLocalStore;
  let casStore: CasBlobStore;
  let transcriptCache: VideoTranscriptCache;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-video-reparse-'));
    localStore = new TestLocalStore(join(rootDir, 'test.db'));
    localStore.setAuthSession(user('alice'));
    casStore = new CasBlobStore(join(rootDir, 'blobs'), localStore);
    transcriptCache = new VideoTranscriptCache(localStore);
  });

  afterEach(async () => {
    localStore.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  it('overwrites video_note in place in subtitles_only mode and tolerates tag edits during generation', async () => {
    const ingested = await casStore.ingest({
      kind: 'byte_stream',
      mimeType: 'video/mp4',
      stream: (async function* () {
        await Promise.resolve();
        yield Buffer.from('mp4-bytes');
      })(),
    });
    expect(ingested.ok).toBe(true);
    if (!ingested.ok) return;
    const vHash = ingested.value.hash;

    transcriptCache.set({
      sourceKey: `media:${vHash}`,
      sourceType: 'platform_subtitle',
      language: 'zh',
      segments: [{ startSec: 5, endSec: 15, text: '第一段字幕内容' }],
    });

    const doc = localStore.createDocument({
      kind: 'video_note',
      title: 'Tech Talk',
      contentMd: 'old summary',
      tags: ['初始标签'],
      assetHashes: [vHash],
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          sourceUrl: 'local://talk.mp4',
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
      tempDir: join(rootDir, 'tmp'),
    });

    const pending = runner.regenerateVideoNote({
      taskId: 'regen-overwrite',
      docId: doc.id,
      reparseMode: 'subtitles_only',
      targetMode: 'overwrite',
    });
    localStore.updateDocument(doc.id, { tags: ['初始标签', '新加标签'] });
    const res = await pending;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.id).toBe(doc.id);
    expect(res.value.tags).toEqual(['初始标签', '新加标签']);
    expect(res.value.contentMd).toContain('[00:05](#t=5) 第一段字幕内容');
    expect(res.value.mediaManifest[0]?.blobHash).toBe(vHash);
    expect(localStore.listDocuments()).toHaveLength(1);
  });

  it('bypasses stale transcript cache in full_reparse mode, revives placeholder remote video_note, and preserves archived blob', async () => {
    const ingested = await casStore.ingest({
      kind: 'byte_stream',
      mimeType: 'video/mp4',
      stream: (async function* () {
        await Promise.resolve();
        yield Buffer.from('existing-archived-mp4');
      })(),
    });
    expect(ingested.ok).toBe(true);
    if (!ingested.ok) return;
    const existingBlobHash = ingested.value.hash;

    const url = 'https://media.example.org/watch?v=revive123';
    transcriptCache.set({
      sourceKey: 'url:' + url,
      sourceType: 'platform_subtitle',
      language: 'en',
      segments: [{ startSec: 0, endSec: 5, text: 'STALE_BROKEN_TRANSCRIPT' }],
    });

    const doc = localStore.createDocument({
      kind: 'video_note',
      title: 'Placeholder Video',
      contentMd: '![v](media://v1)\n\n> 转写来源：暂无字幕\n\n暂无可用字幕或转写内容。',
      tags: ['收藏'],
      sourceUrl: url,
      assetHashes: [existingBlobHash],
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          provider: 'generic',
          sourceUrl: url,
          blobHash: existingBlobHash,
          status: 'local',
          archiveState: 'archived',
        },
      ],
    });

    const downloadSubtitles = vi.fn().mockResolvedValue(
      ok({
        language: 'zh',
        segments: [{ startSec: 10, endSec: 25, text: '登录后的全新完整字幕' }],
      }),
    );
    const runner = new RemoteVideoRunner({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ytDlp: {
        dumpMetadata: vi.fn().mockResolvedValue(
          ok({
            id: 'revive123',
            title: 'Revived Full Video',
            uploader: 'Creator',
            durationSec: 180,
            webpageUrl: url,
          }),
        ),
        downloadSubtitles,
        downloadVideo: vi
          .fn()
          .mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'skip video download'))),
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

    const res = await runner.regenerateVideoNote({
      taskId: 'full-reparse-1',
      docId: doc.id,
      reparseMode: 'full_reparse',
      targetMode: 'overwrite',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(downloadSubtitles).toHaveBeenCalledTimes(1);
    expect(res.value.id).toBe(doc.id);
    expect(res.value.title).toBe('Revived Full Video');
    expect(res.value.tags).toEqual(['收藏']);
    expect(res.value.contentMd).toContain('登录后的全新完整字幕');
    expect(res.value.contentMd).not.toContain('STALE_BROKEN_TRANSCRIPT');
    expect(res.value.mediaManifest[0]?.blobHash).toBe(existingBlobHash);
    expect(res.value.mediaManifest[0]?.archiveState).toBe('archived');
    downloadSubtitles.mockResolvedValue(err(createAppError('NOT_FOUND', '无字幕')));
    const empty = await runner.regenerateVideoNote({
      taskId: 'empty',
      docId: doc.id,
      reparseMode: 'full_reparse',
      targetMode: 'overwrite',
    });
    expect(empty.ok).toBe(false);
    expect(localStore.getDocument(doc.id)?.contentMd).toBe(res.value.contentMd);
  });

  it('clears cached transcript and re-extracts from CAS file for local video full_reparse', async () => {
    const ingested = await casStore.ingest({
      kind: 'byte_stream',
      mimeType: 'video/mp4',
      stream: (async function* () {
        await Promise.resolve();
        yield Buffer.from('local-mp4');
      })(),
    });
    expect(ingested.ok).toBe(true);
    if (!ingested.ok) return;
    const vHash = ingested.value.hash;

    transcriptCache.set({
      sourceKey: `media:${vHash}`,
      sourceType: 'asr',
      language: 'zh',
      segments: [{ startSec: 0, endSec: 5, text: 'OLD_CACHED_LOCAL_ASR' }],
    });

    const doc = localStore.createDocument({
      kind: 'video_note',
      title: 'Local Recording',
      contentMd: 'old local content',
      tags: ['本地'],
      assetHashes: [vHash],
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          sourceUrl: 'local://recording.mp4',
          blobHash: vHash,
          durationSec: 60,
          status: 'local',
          archiveState: 'archived',
        },
      ],
    });

    const extractEmbeddedSubtitle = vi
      .fn()
      .mockImplementation(async (_in: string, _idx: number, outPath: string) => {
        await writeFile(
          outPath,
          'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n重新提取的本地内封字幕\n',
          'utf8',
        );
        return ok(outPath);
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
        extractEmbeddedSubtitle,
        probeMedia: vi.fn().mockResolvedValue(
          ok({
            durationSec: 60,
            hasVideo: true,
            hasAudio: true,
            subtitleStreams: [{ index: 0, codecName: 'subrip', language: 'zh' }],
          }),
        ),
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
      taskId: 'local-full-1',
      docId: doc.id,
      reparseMode: 'full_reparse',
      targetMode: 'overwrite',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(extractEmbeddedSubtitle).toHaveBeenCalledTimes(1);
    expect(res.value.id).toBe(doc.id);
    expect(res.value.contentMd).toContain('重新提取的本地内封字幕');
    expect(res.value.contentMd).not.toContain('OLD_CACHED_LOCAL_ASR');
  });

  it('persists and forwards reparseMode and targetMode in VideoJobQueue', async () => {
    const persistence = createKvVideoJobStore(localStore);
    const regenerateVideoNote = vi
      .fn()
      .mockResolvedValue(
        err(createAppError('INTERNAL_ERROR', 'wait for retry', { retryable: true })),
      );

    const queue = new VideoJobQueue({
      localImporter: { importLocalFile: vi.fn() },
      remoteRunner: {
        clipVideoUrl: vi.fn(),
        backfillEmbeddedVideo: vi.fn(),
        regenerateVideoNote,
      },
      persistence,
      logger: createNoopLogger(),
    });
    try {
      const job = queue.enqueueRegenerateNote({
        docId: 'vid-q1',
        expectedVersion: 3,
        displayTitle: 'Demo Video',
        sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
        reparseMode: 'full_reparse',
        targetMode: 'overwrite',
      });
      expect(job?.displayTitle).toBe('重新解析：Demo Video');
      expect(job?.reparseMode).toBe('full_reparse');
      expect(job?.targetMode).toBe('overwrite');

      await vi.waitFor(() => expect(regenerateVideoNote).toHaveBeenCalledTimes(1));
      expect(regenerateVideoNote).toHaveBeenCalledWith(
        expect.objectContaining({
          docId: 'vid-q1',
          expectedVersion: 3,
          reparseMode: 'full_reparse',
          targetMode: 'overwrite',
        }),
        expect.anything(),
      );

      const reloaded = persistence.load();
      expect(reloaded[0]?.expectedVersion).toBe(3);
      expect(reloaded[0]?.reparseMode).toBe('full_reparse');
      expect(reloaded[0]?.targetMode).toBe('overwrite');
    } finally {
      queue.dispose();
    }
  });
});
