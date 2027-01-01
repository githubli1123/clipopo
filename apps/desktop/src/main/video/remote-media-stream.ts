import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolchainResolverPort } from '@clipopo/core';
import { createAppError, err, ok, type AppError, type ClipUrlRouteResult } from '@clipopo/shared';
import type { BrowserCapturedVideo } from './browser-video-capture.js';
import { runProcess } from './process-runner.js';
import type { ResolvedVideoSource } from './resolvers/registry.js';
import { fetchSafeExternal, writeResponseBodyToFile } from './safe-media-fetch.js';

export type MediaStreamResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: AppError; readonly exceededMaxBytes?: boolean };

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
    durationSec: cap.durationSec,
    ...(cap.thumbnailUrl ? { thumbnailUrl: cap.thumbnailUrl } : {}),
    webpageUrl: cap.finalUrl,
    ...(cap.directVideoUrl ? { directVideoUrl: cap.directVideoUrl } : {}),
    ...(cap.directVideoConfirmedMuxed ? { directVideoConfirmedMuxed: true } : {}),
    ...(cap.fallbackVideoUrls?.length ? { fallbackVideoUrls: cap.fallbackVideoUrls } : {}),
    ...(cap.directAudioUrl ? { directAudioUrl: cap.directAudioUrl } : {}),
    ...(cap.manifestUrl ? { manifestUrl: cap.manifestUrl } : {}),
    ...(cap.dashPair ? { dashPair: cap.dashPair } : {}),
    ...(cap.subtitles ? { capturedSubtitles: cap.subtitles } : {}),
    captureHeaders: cap.headers,
    ...(!hasStream ? { isMetadataFallbackOnly: true } : {}),
  };
}

export async function downloadStreamToTemp(params: {
  readonly url: string;
  readonly outPath: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly cookieSourceUrl?: string;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly maxBytes?: number;
}): Promise<MediaStreamResult> {
  try {
    const fetched = await fetchSafeExternal({
      url: params.url,
      headers: params.headers,
      cookieSourceUrl: params.cookieSourceUrl,
      signal: params.signal,
      fetchImpl: params.fetchImpl,
    });
    if (!fetched.ok) {
      return fetched;
    }
    const { resp } = fetched.value;
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => undefined);
      return err(
        createAppError('INTERNAL_ERROR', `媒体流下载失败 (HTTP ${String(resp.status)})`, {
          retryable: resp.status >= 500,
        }),
      );
    }
    const written = await writeResponseBodyToFile({
      resp,
      outPath: params.outPath,
      maxBytes: params.maxBytes,
      signal: params.signal,
    });
    if (!written.ok) {
      return {
        ok: false,
        error: written.error,
        ...(written.exceededMaxBytes ? { exceededMaxBytes: true } : {}),
      };
    }
    return ok(written.value.outPath);
  } catch (error: unknown) {
    await rm(params.outPath, { force: true }).catch(() => undefined);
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

export async function remuxLocalStreamsToMp4(params: {
  readonly videoPath: string;
  readonly audioPath: string;
  readonly mergedPath: string;
  readonly toolchain?: ToolchainResolverPort;
  readonly signal?: AbortSignal;
}): Promise<MediaStreamResult> {
  if (!params.toolchain) {
    return err(
      createAppError('INTERNAL_ERROR', '缺少 ffmpeg 工具链，无法合并音视频流', {
        retryable: false,
      }),
    );
  }
  const ffmpegRes = await params.toolchain.resolveToolPath('ffmpeg');
  if (!ffmpegRes.ok) {
    return ffmpegRes;
  }

  const copyArgs = [
    '-y',
    '-i',
    params.videoPath,
    '-i',
    params.audioPath,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    params.mergedPath,
  ];
  const proc = await runProcess({
    command: ffmpegRes.value,
    args: copyArgs,
    timeoutMs: 5 * 60_000,
    signal: params.signal,
  });
  if (proc.aborted) {
    return err(createAppError('FORBIDDEN', '音视频合并已取消', { retryable: true }));
  }
  if (!proc.timedOut && proc.exitCode === 0) {
    return ok(params.mergedPath);
  }
  if (proc.timedOut) {
    return err(createAppError('INTERNAL_ERROR', '音视频合并超时', { retryable: false }));
  }

  const aacArgs = [
    '-y',
    '-i',
    params.videoPath,
    '-i',
    params.audioPath,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    params.mergedPath,
  ];
  const retry = await runProcess({
    command: ffmpegRes.value,
    args: aacArgs,
    timeoutMs: 5 * 60_000,
    signal: params.signal,
  });
  if (retry.aborted) {
    return err(createAppError('FORBIDDEN', '音视频合并已取消', { retryable: true }));
  }
  if (retry.timedOut || retry.exitCode !== 0) {
    return err(
      createAppError(
        'INTERNAL_ERROR',
        retry.stderr.trim() || proc.stderr.trim() || 'DASH 音视频合并失败',
        {
          retryable: false,
        },
      ),
    );
  }
  return ok(params.mergedPath);
}

export async function remuxDashPairToMp4(params: {
  readonly taskId: string;
  readonly tempDir: string;
  readonly dashPair: { readonly videoUrl: string; readonly audioUrl: string };
  readonly headers?: Readonly<Record<string, string>>;
  readonly cookieSourceUrl?: string;
  readonly toolchain?: ToolchainResolverPort;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly maxBytes?: number;
}): Promise<MediaStreamResult> {
  if (!params.toolchain) {
    return err(
      createAppError('INTERNAL_ERROR', '缺少 ffmpeg 工具链，无法合并 DASH 流', {
        retryable: false,
      }),
    );
  }
  await mkdir(params.tempDir, { recursive: true });
  const videoPart = join(params.tempDir, `${params.taskId}-dash-v.m4s`);
  const audioPart = join(params.tempDir, `${params.taskId}-dash-a.m4s`);
  const mergedPath = join(params.tempDir, `${params.taskId}-merged.mp4`);
  let succeeded = false;

  try {
    const [vRes, aRes] = await Promise.all([
      downloadStreamToTemp({
        url: params.dashPair.videoUrl,
        outPath: videoPart,
        headers: params.headers,
        cookieSourceUrl: params.cookieSourceUrl,
        signal: params.signal,
        fetchImpl: params.fetchImpl,
        maxBytes: params.maxBytes,
      }),
      downloadStreamToTemp({
        url: params.dashPair.audioUrl,
        outPath: audioPart,
        headers: params.headers,
        cookieSourceUrl: params.cookieSourceUrl,
        signal: params.signal,
        fetchImpl: params.fetchImpl,
        maxBytes: params.maxBytes,
      }),
    ]);
    if (!vRes.ok) return vRes;
    if (!aRes.ok) return aRes;

    const remuxRes = await remuxLocalStreamsToMp4({
      videoPath: videoPart,
      audioPath: audioPart,
      mergedPath,
      toolchain: params.toolchain,
      signal: params.signal,
    });
    if (remuxRes.ok) {
      succeeded = true;
    }
    return remuxRes;
  } finally {
    await Promise.all([
      rm(videoPart, { force: true }).catch(() => undefined),
      rm(audioPart, { force: true }).catch(() => undefined),
      ...(!succeeded ? [rm(mergedPath, { force: true }).catch(() => undefined)] : []),
    ]);
  }
}
