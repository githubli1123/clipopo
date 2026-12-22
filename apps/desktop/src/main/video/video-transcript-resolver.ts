import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildOfflineVideoNoteMarkdown,
  parseScreenshotMarkers,
  replaceScreenshotMarkers,
  summarizeVideoTranscript,
  type AsrPort,
  type LlmPort,
  type LoggerPort,
} from '@clipopo/core';
import {
  formatVideoTimestamp,
  type VideoNoteStyle,
  type VideoTranscriptSegment,
  type VideoTranscriptSource,
} from '@clipopo/shared';
import type { VideoJobStage } from '../../shared/ipc.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import { fetchBilibiliSubtitles } from './bilibili-subtitles.js';
import type { FfmpegService } from './ffmpeg-service.js';
import type { OpenAiAsrConfig, OpenAiLlmConfig } from './openai-providers.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import type { YtDlpRequestOptions, YtDlpService } from './ytdlp-service.js';

const MAX_KEYFRAMES = 12;

export interface ResolvedTranscript {
  readonly source: VideoTranscriptSource;
  readonly language: string | null;
  readonly segments: readonly VideoTranscriptSegment[];
}

export interface VideoProgressCallback {
  (stage: VideoJobStage, message: string): void;
}

export interface TranscriptResolverDeps {
  readonly ytDlp: Pick<YtDlpService, 'downloadSubtitles' | 'downloadAudio'>;
  readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'>;
  readonly getCookieHeader: (url: string) => Promise<string>;
  readonly createAsr: (config: OpenAiAsrConfig) => AsrPort;
  readonly logger: LoggerPort;
  readonly tempDir: string;
}

export interface NoteBuilderDeps {
  readonly casStore: Pick<CasBlobStore, 'ingest'>;
  readonly ffmpegService: Pick<FfmpegService, 'extractKeyframeAt'>;
  readonly createLlm: (config: OpenAiLlmConfig) => LlmPort;
  readonly logger: LoggerPort;
  readonly tempDir: string;
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function resolveVideoTranscript(
  params: {
    readonly taskId: string;
    readonly url: string;
    readonly sourceKey: string;
    readonly isBilibili: boolean;
    readonly allowAsr: boolean;
    readonly asrConfig: OpenAiAsrConfig | null;
    readonly ytDlpOpts: YtDlpRequestOptions;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
  },
  deps: TranscriptResolverDeps,
): Promise<ResolvedTranscript> {
  const { taskId, url, sourceKey, isBilibili, allowAsr, asrConfig, ytDlpOpts, signal, onProgress } =
    params;

  const cached = deps.transcriptCache.get(sourceKey);
  if (cached && cached.segments.length > 0) {
    return {
      source: cached.sourceType,
      language: cached.language,
      segments: cached.segments,
    };
  }

  onProgress?.('subtitles', '正在获取平台字幕...');

  if (isBilibili) {
    const bili = await fetchBilibiliSubtitles(
      url,
      { logger: deps.logger, getCookieHeader: deps.getCookieHeader },
      signal,
    );
    if (bili && bili.segments.length > 0) {
      deps.transcriptCache.set({
        sourceKey,
        sourceType: 'platform_subtitle',
        language: bili.language,
        segments: bili.segments,
      });
      return { source: 'platform_subtitle', language: bili.language, segments: bili.segments };
    }
  }

  const subRes = await deps.ytDlp.downloadSubtitles(url, deps.tempDir, `${taskId}-sub`, ytDlpOpts);
  if (subRes.ok && subRes.value && subRes.value.segments.length > 0) {
    deps.transcriptCache.set({
      sourceKey,
      sourceType: 'platform_subtitle',
      language: subRes.value.language,
      segments: subRes.value.segments,
    });
    return {
      source: 'platform_subtitle',
      language: subRes.value.language,
      segments: subRes.value.segments,
    };
  }

  if (allowAsr && asrConfig && !signal?.aborted) {
    onProgress?.('downloading', '未找到平台字幕，正在提取音轨用于语音转写...');
    let audioPath: string | null = null;
    try {
      const audioRes = await deps.ytDlp.downloadAudio(
        url,
        deps.tempDir,
        `${taskId}-asr`,
        ytDlpOpts,
      );
      if (audioRes.ok) {
        audioPath = audioRes.value;
        const audioHash = await sha256File(audioPath);
        const audioKey = `audio:${audioHash}`;
        const cachedAudio = deps.transcriptCache.get(audioKey);
        if (cachedAudio && cachedAudio.segments.length > 0) {
          deps.transcriptCache.set({
            sourceKey,
            sourceType: 'asr',
            language: cachedAudio.language,
            segments: cachedAudio.segments,
          });
          return {
            source: 'asr',
            language: cachedAudio.language,
            segments: cachedAudio.segments,
          };
        }

        onProgress?.('transcribing', '正在使用 Whisper/ASR 转写音频...');
        const asrRes = await deps.createAsr(asrConfig).transcribe({
          audioFilePath: audioPath,
          mimeType: 'audio/mpeg',
          ...(asrConfig.language ? { language: asrConfig.language } : {}),
        });
        if (asrRes.ok && asrRes.value.segments.length > 0) {
          const language = asrRes.value.language ?? asrConfig.language ?? null;
          deps.transcriptCache.set({
            sourceKey: audioKey,
            sourceType: 'asr',
            language,
            segments: asrRes.value.segments,
          });
          deps.transcriptCache.set({
            sourceKey,
            sourceType: 'asr',
            language,
            segments: asrRes.value.segments,
          });
          return { source: 'asr', language, segments: asrRes.value.segments };
        }
        if (!asrRes.ok) {
          deps.logger.warn('ASR transcription failed, continuing without transcript', {
            taskId,
            code: asrRes.error.code,
            message: asrRes.error.message,
          });
        }
      } else {
        deps.logger.warn('audio download for ASR failed', {
          taskId,
          code: audioRes.error.code,
          message: audioRes.error.message,
        });
      }
    } finally {
      if (audioPath) {
        await rm(audioPath, { force: true }).catch(() => undefined);
      }
    }
  }

  return { source: 'none', language: null, segments: [] };
}

function transcriptSourceLabel(source: VideoTranscriptSource): string {
  switch (source) {
    case 'platform_subtitle':
      return '平台字幕';
    case 'asr':
      return '语音转写';
    case 'none':
      return '暂无字幕';
  }
}

async function extractAndReplaceKeyframes(
  params: {
    readonly taskId: string;
    readonly summaryMd: string;
    readonly videoFilePath: string;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
  },
  deps: Pick<NoteBuilderDeps, 'casStore' | 'ffmpegService' | 'tempDir'>,
): Promise<{ readonly summaryMd: string; readonly extraAssetHashes: string[] }> {
  const markers = parseScreenshotMarkers(params.summaryMd).slice(0, MAX_KEYFRAMES);
  if (markers.length === 0) {
    return { summaryMd: params.summaryMd, extraAssetHashes: [] };
  }
  params.onProgress?.('screenshotting', `正在抽取 ${String(markers.length)} 张关键帧截图...`);
  await mkdir(deps.tempDir, { recursive: true });
  const blobBySecond = new Map<number, string>();
  const extraAssetHashes: string[] = [];

  for (const marker of markers) {
    if (params.signal?.aborted) break;
    const framePath = join(deps.tempDir, `${params.taskId}-kf-${String(marker.seconds)}.jpg`);
    try {
      const frameRes = await deps.ffmpegService.extractKeyframeAt(
        params.videoFilePath,
        marker.seconds,
        framePath,
        params.signal,
      );
      if (!frameRes.ok) continue;
      const ingested = await deps.casStore.ingest({
        kind: 'file_path',
        path: framePath,
        mimeType: 'image/jpeg',
      });
      if (!ingested.ok) continue;
      blobBySecond.set(marker.seconds, ingested.value.hash);
      extraAssetHashes.push(ingested.value.hash);
    } finally {
      await rm(framePath, { force: true }).catch(() => undefined);
    }
  }

  return {
    summaryMd: replaceScreenshotMarkers(params.summaryMd, blobBySecond),
    extraAssetHashes,
  };
}

export async function buildVideoNoteContent(
  params: {
    readonly taskId: string;
    readonly title: string;
    readonly mediaId: string;
    readonly durationSec?: number;
    readonly sourceUrl?: string | null;
    readonly transcript: ResolvedTranscript;
    readonly noteStyle: VideoNoteStyle;
    readonly videoFilePath?: string | null;
    readonly llmConfig: OpenAiLlmConfig | null;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
  },
  deps: NoteBuilderDeps,
): Promise<{
  readonly contentMd: string;
  readonly extraAssetHashes: string[];
  readonly summaryMd?: string;
}> {
  const {
    taskId,
    title,
    mediaId,
    durationSec,
    sourceUrl,
    transcript,
    noteStyle,
    videoFilePath,
    llmConfig,
    signal,
    onProgress,
  } = params;

  if (llmConfig && transcript.segments.length > 0 && !signal?.aborted) {
    onProgress?.('summarizing', '正在调用 AI 生成结构化视频笔记...');
    const summaryRes = await summarizeVideoTranscript(deps.createLlm(llmConfig), {
      title,
      segments: transcript.segments,
      style: noteStyle,
      includeScreenshots: Boolean(videoFilePath),
    });

    if (summaryRes.ok) {
      let summaryMd = summaryRes.value.markdown;
      let extraAssetHashes: string[] = [];
      if (videoFilePath && !signal?.aborted) {
        const kf = await extractAndReplaceKeyframes(
          { taskId, summaryMd, videoFilePath, signal, onProgress },
          deps,
        );
        summaryMd = kf.summaryMd;
        extraAssetHashes = kf.extraAssetHashes;
      }

      const metaParts: string[] = [];
      if (durationSec !== undefined && Number.isFinite(durationSec) && durationSec > 0) {
        metaParts.push(`时长：${formatVideoTimestamp(durationSec)}`);
      }
      metaParts.push(`转写来源：${transcriptSourceLabel(transcript.source)}`);
      if (sourceUrl?.trim()) {
        metaParts.push(`来源：[原链接](${sourceUrl.trim()})`);
      }

      const contentMd = [
        `![${title}](media://${mediaId})`,
        metaParts.map((p) => `> ${p}`).join('\n'),
        summaryMd,
      ].join('\n\n');

      return { contentMd, extraAssetHashes, summaryMd };
    }

    deps.logger.warn('LLM video summary failed, falling back to offline timeline', {
      taskId,
      code: summaryRes.error.code,
      message: summaryRes.error.message,
    });
  }

  return {
    contentMd: buildOfflineVideoNoteMarkdown({
      title,
      mediaId,
      durationSec,
      sourceUrl,
      transcriptSource: transcript.source,
      segments: transcript.segments,
    }),
    extraAssetHashes: [],
  };
}
