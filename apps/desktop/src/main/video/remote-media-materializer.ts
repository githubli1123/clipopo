import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AsrPort, LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import type { MediaAsset } from '@clipopo/shared';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { FfmpegService, ProbedMediaInfo } from './ffmpeg-service.js';
import type { OpenAiAsrConfig } from './openai-providers.js';
import { materializeCapturedMedia } from './remote-media-selector.js';
import {
  buildSourceFromBrowserCapture,
  downloadStreamToTemp,
  remuxDashPairToMp4,
} from './remote-media-stream.js';
import type { ResolvedVideoSource, VideoTraceCallback } from './resolvers/registry.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import {
  transcribeAudioFileWithChunking,
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-transcript-resolver.js';

export { buildSourceFromBrowserCapture, downloadStreamToTemp, remuxDashPairToMp4 };

const NO_AUDIO_DIAGNOSTIC =
  '捕获到的视频流不包含音轨（可能是平台 DASH 纯画面流），未作为完整有声 MP4 归档；可重试剪藏或点击「关联本地视频」挂载含音轨的文件';

const AUDIO_ONLY_DIAGNOSTIC =
  '仅捕获到纯音频流（未捕获到画面轨），未按完整视频归档；可重试剪藏或点击「关联本地视频」挂载完整视频';

const safeRemove = (p: string | null): Promise<void> =>
  p ? rm(p, { force: true }).catch(() => undefined) : Promise.resolve();

export async function processCapturedVideoSource(
  params: {
    readonly taskId: string;
    readonly meta: ResolvedVideoSource;
    readonly sourceKey: string;
    readonly shouldArchive: boolean;
    readonly allowAsr: boolean;
    readonly asrConfig: OpenAiAsrConfig | null;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: VideoTraceCallback;
    readonly maxDownloadBytes?: number;
    readonly isSoftAutoLimit?: boolean;
  },
  deps: {
    readonly tempDir: string;
    readonly casStore: Pick<CasBlobStore, 'ingest'>;
    readonly ffmpegService: Pick<
      FfmpegService,
      'probeMedia' | 'extractMonoAudio' | 'splitAudioIntoChunks'
    >;
    readonly toolchain?: ToolchainResolverPort;
    readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'>;
    readonly createAsr: (config: OpenAiAsrConfig) => AsrPort;
    readonly logger: LoggerPort;
    readonly fetchImpl?: typeof fetch;
  },
): Promise<{
  readonly tempMediaPath: string | null;
  readonly mediaBlobHash: string | null;
  readonly archiveState: MediaAsset['archiveState'];
  readonly transcript: ResolvedTranscript;
  readonly probed?: ProbedMediaInfo | null;
}> {
  const {
    taskId,
    meta,
    sourceKey,
    shouldArchive,
    allowAsr,
    asrConfig,
    signal,
    onProgress,
    onTrace,
  } = params;
  let transcript: ResolvedTranscript = { source: 'none', language: null, segments: [] };
  if (meta.capturedSubtitles && meta.capturedSubtitles.segments.length > 0) {
    transcript = {
      source: 'platform_subtitle',
      language: meta.capturedSubtitles.language,
      segments: meta.capturedSubtitles.segments,
    };
    deps.transcriptCache.set({
      sourceKey,
      sourceType: 'platform_subtitle',
      language: transcript.language,
      segments: transcript.segments,
    });
    onTrace?.(
      'subtitles',
      'browser_subtitles',
      `浏览器上下文命中字幕（${String(transcript.segments.length)} 段）`,
    );
  }

  const needVideo =
    shouldArchive || (transcript.segments.length === 0 && allowAsr && Boolean(asrConfig));
  if (!needVideo || signal?.aborted || (!meta.dashPair && !meta.directVideoUrl)) {
    return {
      tempMediaPath: null,
      mediaBlobHash: null,
      archiveState: 'metadata_only',
      transcript,
    };
  }

  await mkdir(deps.tempDir, { recursive: true });
  onProgress?.('downloading', '正在回放下载浏览器捕获的媒体流...');
  const materialized = await materializeCapturedMedia(
    { taskId, meta, signal, onTrace, maxDownloadBytes: params.maxDownloadBytes },
    deps,
  );
  const failEmpty = (diagnostic: string): ResolvedTranscript =>
    transcript.segments.length > 0
      ? transcript
      : { source: 'none', language: null, segments: [], diagnostic };

  const runAsrOnFile = async (
    mediaPath: string,
    extraCacheKey?: string,
  ): Promise<ResolvedTranscript> => {
    if (transcript.segments.length > 0 || !allowAsr || !asrConfig || signal?.aborted) {
      return transcript;
    }
    const audioPath = join(deps.tempDir, `${taskId}-cap-mono.mp3`);
    try {
      const audioRes = await deps.ffmpegService.extractMonoAudio(mediaPath, audioPath, signal);
      const durationSec = meta.durationSec ?? materialized.probed?.durationSec;
      if (audioRes.ok) {
        return await transcribeAudioFileWithChunking(
          {
            taskId,
            audioFilePath: audioPath,
            cacheKeys: [sourceKey, ...(extraCacheKey ? [extraCacheKey] : [])],
            asrConfig,
            ...(durationSec !== undefined ? { durationSec } : {}),
            signal,
            onProgress,
          },
          deps,
        );
      }
      deps.logger.warn('captured video mono audio extraction failed', {
        taskId,
        message: audioRes.error.message,
      });
      return failEmpty(`音轨提取失败：${audioRes.error.message}`);
    } finally {
      await safeRemove(audioPath);
    }
  };

  if (materialized.kind === 'video_only') {
    deps.logger.warn('captured video lacks audio track, refusing to archive as complete mp4', {
      taskId,
      url: meta.normalizedUrl,
    });
    onTrace?.(
      'downloading',
      'l2_no_audio',
      'ffprobe 校验发现回放视频无音轨（纯画面流），未按完整 MP4 归档',
    );
    return {
      tempMediaPath: null,
      mediaBlobHash: null,
      archiveState: shouldArchive ? 'failed' : 'metadata_only',
      transcript: failEmpty(NO_AUDIO_DIAGNOSTIC),
      probed: materialized.probed,
    };
  }

  if (materialized.kind === 'audio_only' && materialized.path) {
    deps.logger.warn('captured stream is audio-only without video track; using for ASR only', {
      taskId,
      url: meta.normalizedUrl,
    });
    onTrace?.(
      'downloading',
      'l2_audio_only',
      '仅捕获到纯音频流（未匹配到画面轨），将用于语音转写与 AI 总结，不按完整视频归档',
    );
    try {
      if (transcript.segments.length === 0 && allowAsr && asrConfig && !signal?.aborted) {
        transcript = await runAsrOnFile(materialized.path);
      } else {
        transcript = failEmpty(AUDIO_ONLY_DIAGNOSTIC);
      }
    } finally {
      await safeRemove(materialized.path);
    }
    return {
      tempMediaPath: null,
      mediaBlobHash: null,
      archiveState: shouldArchive ? 'failed' : 'metadata_only',
      transcript,
      probed: materialized.probed,
    };
  }

  if (materialized.kind === 'none' || !materialized.path) {
    const needsConfirm =
      Boolean(materialized.exceededMaxBytes) && Boolean(params.isSoftAutoLimit) && shouldArchive;
    return {
      tempMediaPath: null,
      mediaBlobHash: null,
      archiveState: needsConfirm ? 'needs_confirm' : shouldArchive ? 'failed' : 'metadata_only',
      transcript: failEmpty(materialized.errorMessage ?? '媒体流下载失败'),
      probed: materialized.probed,
    };
  }

  const tempMediaPath = materialized.path;
  let mediaBlobHash: string | null = null;
  let archiveState: MediaAsset['archiveState'] = 'metadata_only';
  onTrace?.(
    'downloading',
    materialized.method,
    materialized.kind === 'muxed'
      ? '已获取完整有声 MP4（ffprobe 已校验含画面与音轨）'
      : '已下载捕获 MP4',
  );
  if (shouldArchive) {
    const ingested = await deps.casStore.ingest({
      kind: 'file_path',
      path: tempMediaPath,
      mimeType: 'video/mp4',
    });
    if (ingested.ok) {
      mediaBlobHash = ingested.value.hash;
      archiveState = 'archived';
    } else {
      archiveState = 'failed';
    }
  }
  transcript = await runAsrOnFile(
    tempMediaPath,
    mediaBlobHash ? `media:${mediaBlobHash}` : undefined,
  );
  return { tempMediaPath, mediaBlobHash, archiveState, transcript, probed: materialized.probed };
}
