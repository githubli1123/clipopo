import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  hasRealTranscriptTimestamps,
  type LoggerPort,
  type ToolchainResolverPort,
} from '@clipopo/core';
import { ok, type MediaAsset, type VideoSafetyValves } from '@clipopo/shared';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { FfmpegService, ProbedMediaInfo } from './ffmpeg-service.js';
import { materializeCapturedMedia } from './remote-media-selector.js';
import {
  buildSourceFromBrowserCapture,
  downloadStreamToTemp,
  remuxDashPairToMp4,
} from './remote-media-stream.js';
import type { ResolvedVideoSource, VideoTraceCallback } from './resolvers/registry.js';
import type { RemoteVideoRuntime } from './remote-video-types.js';
import type { YtDlpRequestOptions } from './ytdlp-service.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import {
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-transcript-resolver.js';

export { buildSourceFromBrowserCapture, downloadStreamToTemp, remuxDashPairToMp4 };

export async function downloadPreviewSource(
  rt: RemoteVideoRuntime,
  params: {
    taskId: string;
    meta: ResolvedVideoSource;
    transcript: ResolvedTranscript;
    valves: VideoSafetyValves;
    ytDlpOpts: YtDlpRequestOptions;
    signal: AbortSignal;
    onProgress?: VideoProgressCallback;
  },
) {
  const { taskId, meta, valves, transcript, ytDlpOpts, signal, onProgress } = params;
  if (
    meta.isAudioOnly ||
    meta.isMetadataFallbackOnly ||
    !meta.durationSec ||
    meta.durationSec > valves.maxAutoArchiveDurationSec ||
    (meta.filesizeApprox ?? 0) > valves.maxAutoArchiveBytes ||
    hasRealTranscriptTimestamps(transcript.segments)
  )
    return ok(null);

  onProgress?.('downloading', '正在临时下载视频以提取预览画面...');
  const stream = meta.dashPair?.videoUrl ?? meta.directVideoUrl;
  if (stream) {
    return downloadStreamToTemp({
      url: stream,
      outPath: join(rt.tempDir, taskId + '-preview.mp4'),
      headers: meta.captureHeaders,
      cookieSourceUrl: meta.webpageUrl ?? meta.normalizedUrl,
      signal,
      maxBytes: valves.maxAutoArchiveBytes,
    });
  }
  return rt.deps.ytDlp.downloadVideo(
    meta.manifestUrl ?? meta.normalizedUrl,
    rt.tempDir,
    taskId + '-preview',
    valves.qualityCap,
    {
      ...ytDlpOpts,
      refererUrl: meta.refererUrl ?? ytDlpOpts.refererUrl,
      maxFilesizeBytes: valves.maxAutoArchiveBytes,
    },
  );
}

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
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: VideoTraceCallback;
    readonly maxDownloadBytes?: number;
    readonly isSoftAutoLimit?: boolean;
  },
  deps: {
    readonly tempDir: string;
    readonly casStore: Pick<CasBlobStore, 'ingest'>;
    readonly ffmpegService: Pick<FfmpegService, 'probeMedia'>;
    readonly toolchain?: ToolchainResolverPort;
    readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'>;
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
  const { taskId, meta, sourceKey, shouldArchive, signal, onProgress, onTrace } = params;
  signal?.throwIfAborted();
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

  if (!shouldArchive || signal?.aborted || (!meta.dashPair && !meta.directVideoUrl)) {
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
      archiveState: 'failed',
      transcript: failEmpty(NO_AUDIO_DIAGNOSTIC),
      probed: materialized.probed,
    };
  }

  if (materialized.kind === 'audio_only' && materialized.path) {
    deps.logger.warn('captured stream is audio-only without video track', {
      taskId,
      url: meta.normalizedUrl,
    });
    onTrace?.('downloading', 'l2_audio_only', AUDIO_ONLY_DIAGNOSTIC);
    await safeRemove(materialized.path);
    return {
      tempMediaPath: null,
      mediaBlobHash: null,
      archiveState: 'failed',
      transcript: failEmpty(AUDIO_ONLY_DIAGNOSTIC),
      probed: materialized.probed,
    };
  }

  if (materialized.kind === 'none' || !materialized.path) {
    const needsConfirm = Boolean(materialized.exceededMaxBytes) && Boolean(params.isSoftAutoLimit);
    return {
      tempMediaPath: null,
      mediaBlobHash: null,
      archiveState: needsConfirm ? 'needs_confirm' : 'failed',
      transcript: failEmpty(materialized.errorMessage ?? '媒体流下载失败'),
      probed: materialized.probed,
    };
  }

  const tempMediaPath = materialized.path;
  onTrace?.(
    'downloading',
    materialized.method,
    materialized.kind === 'muxed'
      ? '已获取完整有声 MP4（ffprobe 已校验含画面与音轨）'
      : '已下载捕获 MP4',
  );
  const ingested = await deps.casStore.ingest({
    kind: 'file_path',
    path: tempMediaPath,
    mimeType: 'video/mp4',
  });
  return {
    tempMediaPath,
    mediaBlobHash: ingested.ok ? ingested.value.hash : null,
    archiveState: ingested.ok ? 'archived' : 'failed',
    transcript,
    probed: materialized.probed,
  };
}
