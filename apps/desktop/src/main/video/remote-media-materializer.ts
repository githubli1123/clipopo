import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AsrPort, LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import {
  createAppError,
  err,
  ok,
  type AppError,
  type ClipUrlRouteResult,
  type MediaAsset,
  type Result,
} from '@clipopo/shared';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { FfmpegService } from './ffmpeg-service.js';
import type { OpenAiAsrConfig } from './openai-providers.js';
import { runProcess } from './process-runner.js';
import type { BrowserCapturedVideo } from './browser-video-capture.js';
import type { ResolvedVideoSource, VideoTraceCallback } from './resolvers/registry.js';

export function buildSourceFromBrowserCapture(
  cap: BrowserCapturedVideo,
  route: ClipUrlRouteResult,
): ResolvedVideoSource {
  const hasStream = Boolean(cap.directVideoUrl || cap.manifestUrl || cap.dashPair);
  return {
    normalizedUrl: cap.finalUrl,
    platform: route.kind === 'video' ? route.platform : 'generic',
    ...(route.kind === 'video' && route.videoId ? { videoId: route.videoId } : {}),
    title: cap.title,
    ...(cap.thumbnailUrl ? { thumbnailUrl: cap.thumbnailUrl } : {}),
    webpageUrl: cap.finalUrl,
    ...(cap.directVideoUrl ? { directVideoUrl: cap.directVideoUrl } : {}),
    ...(cap.manifestUrl ? { manifestUrl: cap.manifestUrl } : {}),
    ...(cap.dashPair ? { dashPair: cap.dashPair } : {}),
    ...(cap.subtitles ? { capturedSubtitles: cap.subtitles } : {}),
    captureHeaders: cap.headers,
    ...(!hasStream ? { isMetadataFallbackOnly: true } : {}),
  };
}
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import {
  transcribeAudioFileWithChunking,
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-transcript-resolver.js';

export async function downloadStreamToTemp(params: {
  readonly url: string;
  readonly outPath: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}): Promise<Result<string, AppError>> {
  const fetchImpl = params.fetchImpl ?? fetch;
  try {
    const resp = await fetchImpl(params.url, {
      headers: params.headers ? { ...params.headers } : undefined,
      redirect: 'follow',
      signal: params.signal ?? AbortSignal.timeout(30 * 60_000),
    });
    if (!resp.ok) {
      return err(
        createAppError('INTERNAL_ERROR', `媒体流下载失败 (HTTP ${String(resp.status)})`, {
          retryable: resp.status >= 500,
        }),
      );
    }
    const bytes = new Uint8Array(await resp.arrayBuffer());
    if (bytes.byteLength === 0) {
      return err(createAppError('INTERNAL_ERROR', '媒体流返回空内容', { retryable: false }));
    }
    await writeFile(params.outPath, bytes);
    return ok(params.outPath);
  } catch (error: unknown) {
    if (params.signal?.aborted) {
      return err(createAppError('FORBIDDEN', '媒体下载已取消', { retryable: true }));
    }
    return err(
      createAppError('INTERNAL_ERROR', error instanceof Error ? error.message : '媒体流下载失败', {
        retryable: true,
        cause: error,
      }),
    );
  }
}

export async function remuxDashPairToMp4(params: {
  readonly taskId: string;
  readonly tempDir: string;
  readonly dashPair: { readonly videoUrl: string; readonly audioUrl: string };
  readonly headers?: Readonly<Record<string, string>>;
  readonly toolchain?: ToolchainResolverPort;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}): Promise<Result<string, AppError>> {
  if (!params.toolchain) {
    return err(
      createAppError('INTERNAL_ERROR', '缺少 ffmpeg 工具链，无法合并 DASH 流', {
        retryable: false,
      }),
    );
  }
  const ffmpegRes = await params.toolchain.resolveToolPath('ffmpeg');
  if (!ffmpegRes.ok) {
    return ffmpegRes;
  }
  await mkdir(params.tempDir, { recursive: true });
  const videoPart = join(params.tempDir, `${params.taskId}-dash-v.m4s`);
  const audioPart = join(params.tempDir, `${params.taskId}-dash-a.m4s`);
  const mergedPath = join(params.tempDir, `${params.taskId}-merged.mp4`);

  try {
    const [vRes, aRes] = await Promise.all([
      downloadStreamToTemp({
        url: params.dashPair.videoUrl,
        outPath: videoPart,
        headers: params.headers,
        signal: params.signal,
        fetchImpl: params.fetchImpl,
      }),
      downloadStreamToTemp({
        url: params.dashPair.audioUrl,
        outPath: audioPart,
        headers: params.headers,
        signal: params.signal,
        fetchImpl: params.fetchImpl,
      }),
    ]);
    if (!vRes.ok) return vRes;
    if (!aRes.ok) return aRes;

    const proc = await runProcess({
      command: ffmpegRes.value,
      args: ['-y', '-i', videoPart, '-i', audioPart, '-c', 'copy', mergedPath],
      timeoutMs: 5 * 60_000,
      signal: params.signal,
    });
    if (proc.aborted) {
      return err(createAppError('FORBIDDEN', '音视频合并已取消', { retryable: true }));
    }
    if (proc.timedOut || proc.exitCode !== 0) {
      return err(
        createAppError('INTERNAL_ERROR', proc.stderr.trim() || 'DASH 音视频合并失败', {
          retryable: false,
        }),
      );
    }
    return ok(mergedPath);
  } finally {
    await Promise.all([
      rm(videoPart, { force: true }).catch(() => undefined),
      rm(audioPart, { force: true }).catch(() => undefined),
    ]);
  }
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
    readonly ffmpegService: Pick<FfmpegService, 'extractMonoAudio' | 'splitAudioIntoChunks'>;
    readonly toolchain?: ToolchainResolverPort;
    readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'>;
    readonly createAsr: (config: OpenAiAsrConfig) => AsrPort;
    readonly logger: LoggerPort;
  },
): Promise<{
  readonly tempMediaPath: string | null;
  readonly mediaBlobHash: string | null;
  readonly archiveState: MediaAsset['archiveState'];
  readonly transcript: ResolvedTranscript;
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
  if (!needVideo || signal?.aborted) {
    return { tempMediaPath, mediaBlobHash, archiveState, transcript };
  }

  await mkdir(deps.tempDir, { recursive: true });
  onProgress?.('downloading', '正在回放下载浏览器捕获的媒体流...');
  let dlRes: Result<string, AppError>;
  if (meta.dashPair) {
    dlRes = await remuxDashPairToMp4({
      taskId,
      tempDir: deps.tempDir,
      dashPair: meta.dashPair,
      headers: meta.captureHeaders,
      toolchain: deps.toolchain,
      signal,
    });
  } else if (meta.directVideoUrl) {
    dlRes = await downloadStreamToTemp({
      url: meta.directVideoUrl,
      outPath: join(deps.tempDir, `${taskId}-captured.mp4`),
      headers: meta.captureHeaders,
      signal,
    });
  } else {
    return { tempMediaPath, mediaBlobHash, archiveState, transcript };
  }

  if (!dlRes.ok) {
    return {
      tempMediaPath,
      mediaBlobHash,
      archiveState: shouldArchive ? 'failed' : 'metadata_only',
      transcript:
        transcript.segments.length > 0
          ? transcript
          : { source: 'none', language: null, segments: [], diagnostic: dlRes.error.message },
    };
  }
  tempMediaPath = dlRes.value;
  onTrace?.('downloading', meta.dashPair ? 'dash_remux' : 'l2_replay', '已获取完整有声 MP4');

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

  if (transcript.segments.length === 0 && asrConfig && !signal?.aborted) {
    const audioPath = join(deps.tempDir, `${taskId}-cap-mono.mp3`);
    try {
      const audioRes = await deps.ffmpegService.extractMonoAudio(tempMediaPath, audioPath, signal);
      if (audioRes.ok) {
        transcript = await transcribeAudioFileWithChunking(
          {
            taskId,
            audioFilePath: audioPath,
            cacheKeys: [sourceKey, ...(mediaBlobHash ? [`media:${mediaBlobHash}`] : [])],
            asrConfig,
            ...(meta.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
            signal,
            onProgress,
          },
          deps,
        );
      }
    } finally {
      await rm(audioPath, { force: true }).catch(() => undefined);
    }
  }
  return { tempMediaPath, mediaBlobHash, archiveState, transcript };
}
