import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import type { FfmpegService, ProbedMediaInfo } from './ffmpeg-service.js';
import {
  downloadStreamToTemp,
  remuxDashPairToMp4,
  remuxLocalStreamsToMp4,
} from './remote-media-stream.js';
import type { ResolvedVideoSource, VideoTraceCallback } from './resolvers/registry.js';

export type MaterializedMediaKind = 'muxed' | 'video_only' | 'audio_only' | 'unprobed' | 'none';

export interface MaterializedMedia {
  readonly kind: MaterializedMediaKind;
  readonly path: string | null;
  readonly probed: ProbedMediaInfo | null;
  readonly method: 'dash_remux' | 'l2_replay';
  readonly errorMessage?: string;
  readonly exceededMaxBytes?: boolean;
}

interface TrackEntry {
  readonly path: string;
  readonly probed: ProbedMediaInfo;
}

const safeRemove = (p: string | null): Promise<void> =>
  p ? rm(p, { force: true }).catch(() => undefined) : Promise.resolve();

function classifyProbed(probed: ProbedMediaInfo | null): MaterializedMediaKind {
  if (!probed) return 'unprobed';
  if (probed.hasVideo && probed.hasAudio) return 'muxed';
  if (probed.hasVideo && !probed.hasAudio) return 'video_only';
  if (!probed.hasVideo && probed.hasAudio) return 'audio_only';
  return 'none';
}

function pickBestTrackPair(
  videos: readonly TrackEntry[],
  audios: readonly TrackEntry[],
  attempted: ReadonlySet<string>,
): { readonly video: TrackEntry; readonly audio: TrackEntry; readonly key: string } | null {
  let bestClose: { video: TrackEntry; audio: TrackEntry; key: string; diff: number } | null = null;
  let firstAny: { video: TrackEntry; audio: TrackEntry; key: string } | null = null;

  for (const video of videos) {
    for (const audio of audios) {
      const key = `${video.path}::${audio.path}`;
      if (attempted.has(key)) continue;
      if (!firstAny) firstAny = { video, audio, key };
      if (
        typeof video.probed.durationSec === 'number' &&
        typeof audio.probed.durationSec === 'number'
      ) {
        const diff = Math.abs(video.probed.durationSec - audio.probed.durationSec);
        if (diff <= 3 && (!bestClose || diff < bestClose.diff)) {
          bestClose = { video, audio, key, diff };
        }
      }
    }
  }
  return bestClose
    ? { video: bestClose.video, audio: bestClose.audio, key: bestClose.key }
    : firstAny;
}

export async function materializeCapturedMedia(
  params: {
    readonly taskId: string;
    readonly meta: ResolvedVideoSource;
    readonly signal?: AbortSignal;
    readonly onTrace?: VideoTraceCallback;
    readonly maxDownloadBytes?: number;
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
  const videoOnlyPool: TrackEntry[] = [];
  const audioOnlyPool: TrackEntry[] = [];
  const attemptedRemuxPairs = new Set<string>();
  const downloadedUrls = new Set<string>();
  let winner: MaterializedMedia | null = null;
  let lastErr: string | undefined;
  let exceededMaxBytes = false;
  let remuxSeq = 0;

  const probe = async (path: string): Promise<ProbedMediaInfo | null> => {
    const res = await deps.ffmpegService.probeMedia(path, signal);
    if (res.ok) return res.value;
    deps.logger.warn('captured video ffprobe failed', { taskId, path, message: res.error.message });
    return null;
  };

  const tryRemuxMatchedPair = async (): Promise<boolean> => {
    while (!signal?.aborted) {
      const pair = pickBestTrackPair(videoOnlyPool, audioOnlyPool, attemptedRemuxPairs);
      if (!pair) return false;
      attemptedRemuxPairs.add(pair.key);
      const mergedPath = join(deps.tempDir, `${taskId}-paired-${String(remuxSeq++)}.mp4`);
      const remux = await remuxLocalStreamsToMp4({
        videoPath: pair.video.path,
        audioPath: pair.audio.path,
        mergedPath,
        toolchain: deps.toolchain,
        signal,
      });
      if (!remux.ok) {
        lastErr = remux.error.message;
        await safeRemove(mergedPath);
        continue;
      }
      const probed = await probe(remux.value);
      const kind = classifyProbed(probed);
      if (kind === 'muxed' || kind === 'unprobed') {
        onTrace?.(
          'downloading',
          'dash_remux',
          '已将分离的画面轨与音频轨合流为完整有声 MP4（ffprobe 已校验含画面与音轨）',
        );
        winner = { kind, path: remux.value, probed, method: 'dash_remux' };
        return true;
      }
      await safeRemove(remux.value);
    }
    return false;
  };

  const registerCandidateFile = async (
    path: string,
    probed: ProbedMediaInfo | null,
    method: 'dash_remux' | 'l2_replay',
  ): Promise<boolean> => {
    const kind = classifyProbed(probed);
    if (kind === 'muxed' || kind === 'unprobed') {
      winner = { kind, path, probed, method };
      return true;
    }
    if (kind === 'video_only' && probed) {
      videoOnlyPool.push({ path, probed });
      return tryRemuxMatchedPair();
    }
    if (kind === 'audio_only' && probed) {
      audioOnlyPool.push({ path, probed });
      return tryRemuxMatchedPair();
    }
    lastErr = '下载的媒体流不包含有效音视频轨';
    await safeRemove(path);
    return false;
  };

  const tryDirect = async (url: string, suffix: string): Promise<boolean> => {
    if (downloadedUrls.has(url)) return false;
    downloadedUrls.add(url);
    const outPath = join(deps.tempDir, `${taskId}-${suffix}.mp4`);
    const dl = await downloadStreamToTemp({
      url,
      outPath,
      headers: meta.captureHeaders,
      cookieSourceUrl: meta.webpageUrl ?? meta.normalizedUrl,
      signal,
      fetchImpl: deps.fetchImpl,
      maxBytes: params.maxDownloadBytes,
    });
    if (!dl.ok) {
      lastErr = dl.error.message;
      if (dl.exceededMaxBytes) exceededMaxBytes = true;
      return false;
    }
    return registerCandidateFile(dl.value, await probe(dl.value), 'l2_replay');
  };

  const tryDash = async (): Promise<boolean> => {
    if (!meta.dashPair) return false;
    const dl = await remuxDashPairToMp4({
      taskId,
      tempDir: deps.tempDir,
      dashPair: meta.dashPair,
      headers: meta.captureHeaders,
      cookieSourceUrl: meta.webpageUrl ?? meta.normalizedUrl,
      toolchain: deps.toolchain,
      signal,
      fetchImpl: deps.fetchImpl,
      maxBytes: params.maxDownloadBytes,
    });
    if (!dl.ok) {
      lastErr = dl.error.message;
      if (dl.exceededMaxBytes) exceededMaxBytes = true;
      return false;
    }
    return registerCandidateFile(dl.value, await probe(dl.value), 'dash_remux');
  };

  const tryExplicitAudio = async (): Promise<boolean> => {
    if (!meta.directAudioUrl || videoOnlyPool.length === 0 || audioOnlyPool.length > 0) {
      return false;
    }
    return tryDirect(meta.directAudioUrl, 'cap-audio');
  };

  const tryFallbacks = async (): Promise<boolean> => {
    const urls = (meta.fallbackVideoUrls ?? [])
      .filter((u) => u !== meta.directVideoUrl)
      .slice(0, 5);
    for (let i = 0; i < urls.length && !signal?.aborted; i++) {
      const candidate = urls[i];
      if (candidate && (await tryDirect(candidate, `fallback-${String(i)}`))) return true;
    }
    return false;
  };

  const directUrl = meta.directVideoUrl;
  const steps: Array<() => Promise<boolean>> =
    meta.directVideoConfirmedMuxed && directUrl
      ? [() => tryDirect(directUrl, 'captured'), tryDash, tryExplicitAudio, tryFallbacks]
      : meta.dashPair
        ? [
            tryDash,
            ...(directUrl ? [() => tryDirect(directUrl, 'captured')] : []),
            tryExplicitAudio,
            tryFallbacks,
          ]
        : directUrl
          ? [() => tryDirect(directUrl, 'captured'), tryExplicitAudio, tryFallbacks]
          : [];

  for (const step of steps) {
    if (signal?.aborted) break;
    if (await step()) break;
  }

  const cleanupPools = async (keepPath: string | null): Promise<void> => {
    const removals: Array<Promise<void>> = [];
    for (const item of [...videoOnlyPool, ...audioOnlyPool]) {
      if (item.path !== keepPath) removals.push(safeRemove(item.path));
    }
    await Promise.all(removals);
  };

  if (winner) {
    const resolved: MaterializedMedia = winner;
    await cleanupPools(resolved.path);
    return resolved;
  }
  const fallbackAudio = audioOnlyPool[0];
  if (fallbackAudio) {
    await cleanupPools(fallbackAudio.path);
    return {
      kind: 'audio_only',
      path: fallbackAudio.path,
      probed: fallbackAudio.probed,
      method: 'l2_replay',
      ...(lastErr ? { errorMessage: lastErr } : {}),
    };
  }
  const fallbackVideo = videoOnlyPool[0];
  await cleanupPools(null);
  if (fallbackVideo) {
    return {
      kind: 'video_only',
      path: null,
      probed: fallbackVideo.probed,
      method: 'l2_replay',
      ...(lastErr ? { errorMessage: lastErr } : {}),
    };
  }
  return {
    kind: 'none',
    path: null,
    probed: null,
    method: 'l2_replay',
    ...(lastErr ? { errorMessage: lastErr } : {}),
    ...(exceededMaxBytes ? { exceededMaxBytes: true } : {}),
  };
}
