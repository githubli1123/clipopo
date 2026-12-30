import { testDocumentWriter } from '../test-document-writer.js';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AsrPort, LlmPort, LoggerPort } from '@clipopo/core';
import { createAppError, err, ok, VideoClipSettingsSchema } from '@clipopo/shared';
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
    casStore = new CasBlobStore(join(rootDir, 'blobs'), localStore);
  });

  afterEach(async () => {
    localStore.close();
    await rm(rootDir, { recursive: true, force: true });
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
      syncPolicy: 'cloud_sync',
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
      syncPolicy: 'local_only',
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

  it('uses sidecar .srt subtitle, LLM summary, keyframe marker extraction, and collapsible transcript', async () => {
    const videoFile = join(rootDir, 'lesson.mp4');
    await writeFile(videoFile, Buffer.from('lesson-video-bytes'));
    await writeFile(
      join(rootDir, 'lesson.zh.srt'),
      `1\n00:00:10,000 --> 00:00:14,000\n今天讲架构分层\n\n2\n00:01:05,000 --> 00:01:10,000\n第二部分看实践\n`,
    );
    const transcriptCache = new VideoTranscriptCache(localStore.getDatabase());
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
      extractMonoAudio: vi.fn(),
      splitAudioIntoChunks: vi.fn(),
    } as unknown as FfmpegService;
    const llm: LlmPort = {
      complete: vi.fn().mockResolvedValue(
        ok({
          content: '## 一句话核心摘要\n\n分层清晰 [00:10](#t=10)\n\n[Screenshot-00:10]',
          model: 'kimi-test',
        }),
      ),
    };
    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({ noteStyle: 'detailed' }),
        getResolvedLlmConfig: () => ({
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-test',
          model: 'kimi-test',
        }),
        getResolvedAsrConfig: () => null,
      },
      createLlm: () => llm,
    });

    const res = await importer.importLocalFile({ taskId: 'loc-srt', filePath: videoFile });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.contentMd).toContain('## 一句话核心摘要');
    expect(res.value.contentMd).toContain('![关键帧 00:10](blob://');
    expect(res.value.contentMd).toContain('<summary>原始字幕与时间轴（共 2 段）</summary>');
    expect(res.value.contentMd).toContain('[00:10](#t=10) 今天讲架构分层');
  });

  it('extracts embedded subtitle stream when no sidecar file exists', async () => {
    const videoFile = join(rootDir, 'embedded.mkv');
    await writeFile(videoFile, Buffer.from('mkv-bytes'));
    const transcriptCache = new VideoTranscriptCache(localStore.getDatabase());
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
      extractMonoAudio: vi.fn(),
      splitAudioIntoChunks: vi.fn(),
    } as unknown as FfmpegService;
    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getResolvedLlmConfig: () => null,
        getResolvedAsrConfig: () => null,
      },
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

  it('falls back to ASR without timestamps and adds uniform preview frames', async () => {
    const videoFile = join(rootDir, 'raw-talk.mp4');
    await writeFile(videoFile, Buffer.from('raw-talk-bytes'));
    const transcriptCache = new VideoTranscriptCache(localStore.getDatabase());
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
      extractMonoAudio: vi.fn().mockImplementation(async (_in: string, outMp3: string) => {
        await writeFile(outMp3, Buffer.from('small-mp3'));
        return ok(outMp3);
      }),
      splitAudioIntoChunks: vi.fn(),
    } as unknown as FfmpegService;
    const asr: AsrPort = {
      transcribe: vi.fn().mockResolvedValue(
        ok({
          segments: [{ startSec: 0, endSec: 0, text: '这是一段没有时间戳的语音转写。' }],
          model: 'FunAudioLLM/SenseVoiceSmall',
        }),
      ),
    };
    const llm: LlmPort = {
      complete: vi
        .fn()
        .mockResolvedValue(ok({ content: '## 一句话核心摘要\n\n核心内容提炼。', model: 'kimi' })),
    };
    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getResolvedLlmConfig: () => ({
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-llm',
          model: 'kimi',
        }),
        getResolvedAsrConfig: () => ({
          baseUrl: 'https://api.siliconflow.cn/v1',
          apiKey: 'sk-asr',
          model: 'FunAudioLLM/SenseVoiceSmall',
        }),
      },
      createLlm: () => llm,
      createAsr: () => asr,
    });

    const res = await importer.importLocalFile({ taskId: 'loc-asr', filePath: videoFile });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(extractKeyframeAt).toHaveBeenCalledTimes(4);
    expect(res.value.contentMd).toContain('## 画面预览');
    expect(res.value.contentMd).toContain('这是一段没有时间戳的语音转写。');
    expect(res.value.contentMd).not.toContain('[00:00](#t=0)');
  });

  it('splits audio > 20MB into chunks and offsets ASR segment timestamps', async () => {
    const videoFile = join(rootDir, 'long-talk.mp4');
    await writeFile(videoFile, Buffer.from('long-talk-bytes'));
    const transcriptCache = new VideoTranscriptCache(localStore.getDatabase());
    const chunkA = join(rootDir, 'tmp', 'chunk-000.mp3');
    const chunkB = join(rootDir, 'tmp', 'chunk-001.mp3');
    const splitAudioIntoChunks = vi.fn().mockImplementation(async () => {
      await writeFile(chunkA, Buffer.from('c0'));
      await writeFile(chunkB, Buffer.from('c1'));
      return ok([chunkA, chunkB]);
    });
    const ffmpegService = {
      probeMedia: vi
        .fn()
        .mockResolvedValue(ok({ durationSec: 1200, hasVideo: false, hasAudio: true })),
      extractCoverFrame: vi.fn(),
      extractKeyframeAt: vi.fn(),
      extractEmbeddedSubtitle: vi.fn(),
      extractMonoAudio: vi.fn().mockImplementation(async (_in: string, outMp3: string) => {
        await writeFile(outMp3, Buffer.alloc(1));
        await truncate(outMp3, 21 * 1024 * 1024);
        return ok(outMp3);
      }),
      splitAudioIntoChunks,
    } as unknown as FfmpegService;
    const asr: AsrPort = {
      transcribe: vi
        .fn()
        .mockResolvedValueOnce(
          ok({ segments: [{ startSec: 10, endSec: 20, text: 'Part A' }], model: 'w' }),
        )
        .mockResolvedValueOnce(
          ok({ segments: [{ startSec: 5, endSec: 15, text: 'Part B' }], model: 'w' }),
        ),
    };
    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      transcriptCache,
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getResolvedLlmConfig: () => null,
        getResolvedAsrConfig: () => ({
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-asr',
          model: 'whisper-1',
        }),
      },
      createAsr: () => asr,
    });

    const res = await importer.importLocalFile({ taskId: 'loc-big', filePath: videoFile });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(splitAudioIntoChunks).toHaveBeenCalledTimes(1);
    expect(res.value.contentMd).toContain('[00:10](#t=10) Part A');
    expect(res.value.contentMd).toContain('[15:05](#t=905) Part B');
  });

  it('surfaces clear diagnostics for video-only DASH streams and ASR HTTP errors', async () => {
    const dashVideo = join(rootDir, 'video.mp4');
    await writeFile(dashVideo, Buffer.from('dash-video-only'));
    const siblingAudio = join(rootDir, 'audio.mp3');
    await writeFile(siblingAudio, Buffer.from('dash-audio-bytes'));
    const transcriptCache = new VideoTranscriptCache(localStore.getDatabase());
    const extractMonoAudio = vi.fn().mockImplementation(async (_in: string, outMp3: string) => {
      await writeFile(outMp3, Buffer.from('mono-bytes'));
      return ok(outMp3);
    });
    const asrFail: AsrPort = {
      transcribe: vi
        .fn()
        .mockResolvedValue(err(createAppError('INTERNAL_ERROR', 'ASR 请求失败 (HTTP 404)'))),
    };
    const asrSettings = {
      getSettings: () => VideoClipSettingsSchema.parse({}),
      getResolvedLlmConfig: () => null,
      getResolvedAsrConfig: () => ({
        baseUrl: 'https://example.com/api/v1',
        apiKey: 'sk-asr',
        model: 'paraformer-v2',
      }),
    };

    const dashImporter = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService: {
        probeMedia: vi
          .fn()
          .mockResolvedValue(ok({ durationSec: 200, hasVideo: true, hasAudio: false })),
        extractCoverFrame: vi.fn().mockResolvedValue(err(createAppError('NOT_FOUND', 'skip'))),
        extractKeyframeAt: vi.fn().mockResolvedValue(err(createAppError('NOT_FOUND', 'skip'))),
        extractEmbeddedSubtitle: vi.fn(),
        extractMonoAudio,
        splitAudioIntoChunks: vi.fn(),
      } as unknown as FfmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      transcriptCache,
      settingsStore: asrSettings,
      createAsr: () => asrFail,
    });

    const dashRes = await dashImporter.importLocalFile({ taskId: 'loc-dash', filePath: dashVideo });
    expect(dashRes.ok).toBe(true);
    if (!dashRes.ok) return;
    expect(extractMonoAudio).not.toHaveBeenCalled();
    expect(dashRes.value.contentMd).toContain('不包含音轨');

    const audioImporter = new LocalVideoImporter({
      localStore,
      casStore,
      documents: testDocumentWriter(localStore),
      ffmpegService: {
        probeMedia: vi
          .fn()
          .mockResolvedValue(ok({ durationSec: 120, hasVideo: false, hasAudio: true })),
        extractCoverFrame: vi.fn(),
        extractKeyframeAt: vi.fn(),
        extractEmbeddedSubtitle: vi.fn(),
        extractMonoAudio,
        splitAudioIntoChunks: vi.fn(),
      } as unknown as FfmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      transcriptCache,
      settingsStore: asrSettings,
      createAsr: () => asrFail,
    });

    const asrRes = await audioImporter.importLocalFile({
      taskId: 'loc-asr-err',
      filePath: siblingAudio,
    });
    expect(asrRes.ok).toBe(true);
    if (!asrRes.ok) return;
    expect(asrRes.value.contentMd).toContain('ASR 请求失败 (HTTP 404)');
  });
});
