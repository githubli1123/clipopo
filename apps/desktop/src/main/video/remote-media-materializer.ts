import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AsrPort, LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import type { AppError, MediaAsset, Result } from '@clipopo/shared';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { FfmpegService, ProbedMediaInfo } from './ffmpeg-service.js';
import type { OpenAiAsrConfig } from './openai-providers.js';
import {
  buildSourceFromBrowserCapture,
  downloadStreamToTemp,
  remuxDashPairToMp4,
  remuxLocalStreamsToMp4,
} from './remote-media-stream.js';
import type { ResolvedVideoSource, VideoTraceCallback } from './resolvers/registry.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import {
  transcribeAudioFileWithChunking,
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-transcript-resolver.js';

export { buildSourceFromBrowserCapture, downloadStreamToTemp, remuxDashPairToMp4 };

interface MaterializedMedia {
  readonly path: string | null;
  readonly probed: ProbedMediaInfo | null;
  readonly method: 'dash_remux' | 'l2_replay';
  readonly errorMessage?: string;
}

const NO_AUDIO_DIAGNOSTIC =
  '捕获到的视频流不包含音轨（可能是平台 DASH 纯画面流），未作为完整有声 MP4 归档；可重试剪藏或点击「关联本地视频」挂载含音轨的文件';

const safeRemove = (p: string | null): Promise<void> =>
  p ? rm(p, { force: true }).catch(() => undefined) : Promise.resolve();

async function materializeCapturedMedia(
  params: {
    readonly taskId: string;
    readonly meta: ResolvedVideoSource;
    readonly signal?: AbortSignal;
    readonly onTrace?: VideoTraceCallback;
  },
  deps: {
    readonly tempDir: string;
    readonly ffmpegService: Pick<FfmpegService, 'probeMedia'>;
    readonly toolchain?: ToolchainResolverPort;
    readonly logger: LoggerPort;
    readonly fetchImpl?: typeof fetch;
  },
): Promise<MaterializedMedia> {
  const { taskId, meta, signal, onTrace } = params;
  const probe = async (path: string): Promise<ProbedMediaInfo | null> => {
    const res = await deps.ffmpegService.probeMedia(path, signal);
    if (res.ok) return res.value;
    deps.logger.warn('captured video ffprobe failed', { taskId, path, message: res.error.message });
    return null;
  };

  let bestPath: string | null = null;
  let bestProbed: ProbedMediaInfo | null = null;
  let bestMethod: 'dash_remux' | 'l2_replay' = 'l2_replay';
  let lastErr: string | undefined;

  const commit = async (
    path: string,
    probed: ProbedMediaInfo | null,
    method: 'dash_remux' | 'l2_replay',
  ): Promise<boolean> => {
    if (probed?.hasAudio !== false) {
      await safeRemove(bestPath);
      bestPath = path;
      bestProbed = probed;
      bestMethod = method;
      return true;
    }
    if (!bestPath) {
      bestPath = path;
      bestProbed = probed;
      bestMethod = method;
    } else {
      await safeRemove(path);
    }
    return false;
  };

  const tryDirect = async (url: string, suffix: string): Promise<boolean> => {
    const outPath = join(deps.tempDir, `${taskId}-${suffix}.mp4`);
    const dl = await downloadStreamToTemp({
      url,
      outPath,
      headers: meta.captureHeaders,
      signal,
      fetchImpl: deps.fetchImpl,
    });
    if (!dl.ok) {
      lastErr = dl.error.message;
      return false;
    }
    return commit(dl.value, await probe(dl.value), 'l2_replay');
  };

  const tryDash = async (): Promise<boolean> => {
    if (!meta.dashPair) return false;
    const dl: Result<string, AppError> = await remuxDashPairToMp4({
      taskId,
      tempDir: deps.tempDir,
      dashPair: meta.dashPair,
      headers: meta.captureHeaders,
      toolchain: deps.toolchain,
      signal,
      fetchImpl: deps.fetchImpl,
    });
    if (!dl.ok) {
      lastErr = dl.error.message;
      return false;
    }
    const probed = await probe(dl.value);
    if (probed?.hasAudio !== false) return commit(dl.value, probed, 'dash_remux');
    await safeRemove(dl.value);
    return false;
  };

  const tryPairLocalWithAudio = async (): Promise<boolean> => {
    if (!bestPath || !meta.directAudioUrl) return false;
    const audioTmp = join(deps.tempDir, `${taskId}-cap-audio.m4a`);
    const mergedTmp = join(deps.tempDir, `${taskId}-cap-paired.mp4`);
    try {
      const aDl = await downloadStreamToTemp({
        url: meta.directAudioUrl,
        outPath: audioTmp,
        headers: meta.captureHeaders,
        signal,
        fetchImpl: deps.fetchImpl,
      });
      if (!aDl.ok) {
        lastErr = aDl.error.message;
        return false;
      }
      const remux = await remuxLocalStreamsToMp4({
        videoPath: bestPath,
        audioPath: aDl.value,
        mergedPath: mergedTmp,
        toolchain: deps.toolchain,
        signal,
      });
      if (!remux.ok) {
        lastErr = remux.error.message;
        return false;
      }
      const probed = await probe(remux.value);
      if (probed?.hasAudio !== false) {
        onTrace?.('downloading', 'dash_remux', '已将捕获画面与独立音轨合流并通过音轨校验');
        return commit(remux.value, probed, 'dash_remux');
      }
      await safeRemove(remux.value);
      return false;
    } finally {
      await safeRemove(audioTmp);
    }
  };

  const tryFallbacks = async (): Promise<boolean> => {
    const urls = (meta.fallbackVideoUrls ?? [])
      .filter((u) => u !== meta.directVideoUrl)
      .slice(0, 2);
    for (let i = 0; i < urls.length && !signal?.aborted; i++) {
      const candidate = urls[i];
      if (candidate && (await tryDirect(candidate, `fallback-${String(i)}`))) return true;
    }
    return false;
  };

  const directUrl = meta.directVideoUrl;
  const steps: Array<() => Promise<boolean>> =
    meta.directVideoConfirmedMuxed && directUrl
      ? [() => tryDirect(directUrl, 'captured'), tryDash, tryPairLocalWithAudio, tryFallbacks]
      : meta.dashPair
        ? [
            tryDash,
            ...(directUrl ? [() => tryDirect(directUrl, 'captured')] : []),
            tryPairLocalWithAudio,
            tryFallbacks,
          ]
        : directUrl
          ? [() => tryDirect(directUrl, 'captured'), tryPairLocalWithAudio, tryFallbacks]
          : [];

  for (const step of steps) {
    if (signal?.aborted) break;
    if (await step()) break;
  }

  return {
    path: bestPath,
    probed: bestProbed,
    method: bestMethod,
    ...(lastErr ? { errorMessage: lastErr } : {}),
  };
}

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

  let tempMediaPath: string | null = null;
  let mediaBlobHash: string | null = null;
  let archiveState: MediaAsset['archiveState'] = 'metadata_only';
  const needVideo =
    shouldArchive || (transcript.segments.length === 0 && allowAsr && Boolean(asrConfig));
  if (!needVideo || signal?.aborted || (!meta.dashPair && !meta.directVideoUrl)) {
    return { tempMediaPath, mediaBlobHash, archiveState, transcript };
  }

  await mkdir(deps.tempDir, { recursive: true });
  onProgress?.('downloading', '正在回放下载浏览器捕获的媒体流...');
  const materialized = await materializeCapturedMedia({ taskId, meta, signal, onTrace }, deps);
  const failEmpty = (diagnostic: string): ResolvedTranscript =>
    transcript.segments.length > 0
      ? transcript
      : { source: 'none', language: null, segments: [], diagnostic };
  if (!materialized.path) {
    return {
      tempMediaPath,
      mediaBlobHash,
      archiveState: shouldArchive ? 'failed' : 'metadata_only',
      transcript: failEmpty(materialized.errorMessage ?? '媒体流下载失败'),
      probed: materialized.probed,
    };
  }
  if (materialized.probed?.hasAudio === false) {
    await safeRemove(materialized.path);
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

  tempMediaPath = materialized.path;
  onTrace?.(
    'downloading',
    materialized.method,
    materialized.probed?.hasAudio === true
      ? '已获取完整有声 MP4（ffprobe 已校验含音轨）'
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
  if (transcript.segments.length === 0 && allowAsr && asrConfig && !signal?.aborted) {
    const audioPath = join(deps.tempDir, `${taskId}-cap-mono.mp3`);
    try {
      const audioRes = await deps.ffmpegService.extractMonoAudio(tempMediaPath, audioPath, signal);
      const durationSec = meta.durationSec ?? materialized.probed?.durationSec;
      if (audioRes.ok) {
        transcript = await transcribeAudioFileWithChunking(
          {
            taskId,
            audioFilePath: audioPath,
            cacheKeys: [sourceKey, ...(mediaBlobHash ? [`media:${mediaBlobHash}`] : [])],
            asrConfig,
            ...(durationSec !== undefined ? { durationSec } : {}),
            signal,
            onProgress,
          },
          deps,
        );
      } else {
        deps.logger.warn('captured video mono audio extraction failed', {
          taskId,
          message: audioRes.error.message,
        });
        transcript = failEmpty(`音轨提取失败：${audioRes.error.message}`);
      }
    } finally {
      await safeRemove(audioPath);
    }
  }
  return { tempMediaPath, mediaBlobHash, archiveState, transcript, probed: materialized.probed };
}
