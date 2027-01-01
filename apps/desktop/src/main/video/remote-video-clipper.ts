import { rm } from 'node:fs/promises';
import {
  classifyClipUrl,
  createAppError,
  err,
  evaluateVideoAutoArchive,
  type AppError,
  type VideoCapture,
  type MediaAsset,
  ok,
  type Result,
  type VideoAutoArchiveAction,
} from '@clipopo/shared';
import { mutationSignal } from '../document-mutations.js';
import { isSafeExternalUrl } from '../clip/capturer-security.js';
import type { LocalDocument } from '../db/types.js';
import { reclaimUnreferencedBlobsNow } from '../storage/blob-gc.js';
import { processDirectAudioSource } from './remote-audio-download.js';
import {
  buildSourceKey,
  type RemoteVideoRunOptions,
  type RemoteVideoRuntime,
} from './remote-video-embedded.js';
import { downloadPreviewSource, processCapturedVideoSource } from './remote-media-materializer.js';
import {
  buildClippedVideoAsset,
  commitClippedVideoDocument,
  resolveVideoSourceWithFallback,
  type VideoCommitTarget,
} from './remote-video-asset.js';
import { DEFAULT_HARD_MEDIA_DOWNLOAD_BYTES } from './safe-media-fetch.js';
import { buildVideoNoteContent, type ResolvedTranscript } from './video-transcript-resolver.js';

export interface ClipVideoUrlInput {
  readonly taskId: string;
  readonly url: string;
  readonly forceArchive?: boolean;
  readonly bypassTranscriptCache?: boolean;
  readonly commitTarget?: VideoCommitTarget;
}

export async function runClipVideoUrl(
  rt: RemoteVideoRuntime,
  input: ClipVideoUrlInput,
  runOptions?: RemoteVideoRunOptions,
): Promise<Result<LocalDocument, AppError>> {
  return collectVideo(rt, input, runOptions, (params) => commitClippedVideoDocument(rt, params));
}

type Captured = Parameters<typeof commitClippedVideoDocument>[1] &
  Pick<VideoCapture, 'segments' | 'frames'>;
export async function collectVideo<T>(
  rt: RemoteVideoRuntime,
  input: ClipVideoUrlInput,
  runOptions: RemoteVideoRunOptions | undefined,
  commit: (capture: Captured) => Promise<Result<T, AppError>>,
  lease?: { post?: MediaAsset; durationGate: true | ((sec: number) => T) },
): Promise<Result<T, AppError>> {
  const url = input.url.trim();
  if (!isSafeExternalUrl(url)) {
    return err(
      createAppError('INVALID_INPUT', '仅支持安全的公网 http/https 视频链接', { retryable: false }),
    );
  }
  const signal = mutationSignal(rt.deps.localStore, runOptions?.signal);
  const { onProgress, onTrace } = runOptions ?? {};
  const route = classifyClipUrl(url);
  const settings = rt.deps.settingsStore.getSettings();
  const ytDlpOpts = lease?.post ? {} : await rt.buildYtDlpOpts(url, undefined, signal, onProgress);

  onProgress?.('probing', '正在探测媒体元数据...');
  const metaRes = await resolveVideoSourceWithFallback(rt, {
    post: lease?.post,
    reportGates: !!lease,
    url,
    route,
    ytDlpOpts,
    signal,
    onProgress,
    onTrace,
  });
  if (!metaRes.ok) return metaRes;
  if (signal.aborted)
    return err(createAppError('FORBIDDEN', '视频剪藏已取消', { retryable: true }));
  const meta = metaRes.value;
  const checkDuration = async (sec: number): Promise<Result<T, AppError> | undefined> => {
    if (sec <= 7200 || lease?.durationGate === true) return;
    if (lease) return ok(lease.durationGate(sec));
    if (!(await runOptions?.confirmDuration?.(sec)) || signal.aborted)
      return err(createAppError('FORBIDDEN', '未确认长视频采集'));
    return;
  };
  const early = await checkDuration(meta.durationSec ?? 0);
  if (early) return early;
  const platform = meta.platform;
  const videoId = meta.videoId;
  const effectiveUrl = meta.normalizedUrl;
  const sourceKey = buildSourceKey(effectiveUrl, platform, videoId);
  if (input.bypassTranscriptCache) {
    rt.deps.transcriptCache.remove?.(sourceKey);
  }
  const decision = input.forceArchive
    ? { action: 'archive' as VideoAutoArchiveAction }
    : evaluateVideoAutoArchive({
        preset: settings.preset,
        role: 'content',
        contentVideoCountInPage: 1,
        estimatedBytes: meta.filesizeApprox,
        durationSec: meta.durationSec,
        valves: settings.safetyValves,
      });

  const ingestedHashes: string[] = [];
  const reclaimIngested = () =>
    reclaimUnreferencedBlobsNow({
      localStore: rt.deps.localStore,
      casStore: rt.deps.casStore,
      logger: rt.deps.logger,
      hashes: ingestedHashes,
    });
  const cancelAndReclaim = async (): Promise<Result<T, AppError>> => {
    await reclaimIngested();
    return err(createAppError('FORBIDDEN', '视频剪藏已取消', { retryable: true }));
  };

  let tempMediaPath: string | null = null;
  let mediaBlobHash: string | null = null;
  let effectiveDurationSec = meta.durationSec;
  let effectiveWidth = meta.width;
  let effectiveHeight = meta.height;
  let archiveState: MediaAsset['archiveState'] =
    decision.action === 'needs_confirm' ? 'needs_confirm' : 'metadata_only';
  let documentCommitted = false;
  const maxDownloadBytes = input.forceArchive
    ? DEFAULT_HARD_MEDIA_DOWNLOAD_BYTES
    : settings.safetyValves.maxAutoArchiveBytes;
  const downloadOptions = {
    taskId: input.taskId,
    meta,
    sourceKey,
    shouldArchive: decision.action === 'archive',
    maxDownloadBytes,
    isSoftAutoLimit: !input.forceArchive,
    signal,
    onProgress,
    onTrace,
  };

  try {
    const posterBlobHash = await rt.archivePoster(meta.thumbnailUrl, effectiveUrl);
    if (posterBlobHash) ingestedHashes.push(posterBlobHash);

    let transcript: ResolvedTranscript = { source: 'none', language: null, segments: [] };
    if (meta.isMetadataFallbackOnly) {
      transcript = {
        source: 'none',
        language: null,
        segments: [],
        diagnostic: '该视频受站点限制或加密，已保存元数据卡片；可点击「关联本地视频」挂载本地文件',
      };
    } else if (meta.isAudioOnly && meta.directAudioUrl) {
      const audioOut = await processDirectAudioSource(downloadOptions, {
        tempDir: rt.tempDir,
        casStore: rt.deps.casStore,
        transcriptCache: rt.deps.transcriptCache,
      });
      tempMediaPath = audioOut.tempMediaPath;
      mediaBlobHash = audioOut.mediaBlobHash;
      if (mediaBlobHash) ingestedHashes.push(mediaBlobHash);
      if (audioOut.archiveState !== 'metadata_only') archiveState = audioOut.archiveState;
      transcript = audioOut.transcript;
    } else if (meta.directVideoUrl || meta.dashPair) {
      const capOut = await processCapturedVideoSource(downloadOptions, {
        tempDir: rt.tempDir,
        casStore: rt.deps.casStore,
        ffmpegService: rt.deps.ffmpegService,
        toolchain: rt.deps.toolchain,
        transcriptCache: rt.deps.transcriptCache,
        logger: rt.deps.logger,
      });
      tempMediaPath = capOut.tempMediaPath;
      mediaBlobHash = capOut.mediaBlobHash;
      effectiveDurationSec = capOut.probed?.durationSec ?? effectiveDurationSec;
      effectiveWidth = effectiveWidth ?? capOut.probed?.width;
      effectiveHeight = effectiveHeight ?? capOut.probed?.height;
      if (mediaBlobHash) ingestedHashes.push(mediaBlobHash);
      if (capOut.archiveState !== 'metadata_only') archiveState = capOut.archiveState;
      transcript = capOut.transcript;
    } else {
      const ytTargetUrl = meta.manifestUrl ?? effectiveUrl;
      const ytWithReferer = {
        ...ytDlpOpts,
        ...(meta.refererUrl ? { refererUrl: meta.refererUrl } : {}),
      };
      transcript = await rt.resolveTranscriptForUrl({
        taskId: input.taskId,
        url: ytTargetUrl,
        platform,
        videoId,
        ytDlpOpts: ytWithReferer,
        signal,
        onProgress,
        onTrace,
      });

      if (decision.action === 'archive' && !signal.aborted) {
        const dl = await rt.downloadAndIngestVideo(
          ytTargetUrl,
          `${input.taskId}-video`,
          settings.safetyValves.qualityCap,
          { ...ytWithReferer, maxFilesizeBytes: maxDownloadBytes },
          onProgress,
        );
        tempMediaPath = dl.tempPath;
        mediaBlobHash = dl.blobHash;
        archiveState = dl.blobHash ? 'archived' : 'failed';
        if (mediaBlobHash) ingestedHashes.push(mediaBlobHash);
        if (
          !signal.aborted &&
          mediaBlobHash &&
          transcript.segments.length > 0 &&
          transcript.source !== 'none'
        ) {
          rt.deps.transcriptCache.set({
            sourceKey: `media:${mediaBlobHash}`,
            sourceType: transcript.source,
            language: transcript.language,
            segments: transcript.segments,
          });
        }
      }
    }

    if (signal.aborted) return await cancelAndReclaim();

    const extent = transcript.segments.reduce(
      (max, s) => Math.max(max, s.endSec),
      effectiveDurationSec ?? 0,
    );
    if ((meta.durationSec ?? 0) <= 7200 && extent > 7200) {
      const late = await checkDuration(extent);
      if (late) {
        await reclaimIngested();
        return late;
      }
    }
    if (decision.action === 'download_and_discard') {
      const preview = await downloadPreviewSource(rt, {
        ...downloadOptions,
        transcript,
        valves: settings.safetyValves,
        ytDlpOpts,
      });
      if (!preview.ok) {
        await reclaimIngested();
        return preview;
      }
      tempMediaPath = preview.value;
      if (signal.aborted) return await cancelAndReclaim();
    }
    const targetMediaId =
      input.commitTarget?.targetMode === 'overwrite'
        ? (rt.deps.localStore.getDocument(input.commitTarget.docId)?.mediaManifest[0]?.id ?? 'v1')
        : 'v1';
    const built = await buildVideoNoteContent(
      {
        taskId: input.taskId,
        title: meta.title,
        mediaId: targetMediaId,
        durationSec: effectiveDurationSec,
        sourceUrl: meta.webpageUrl ?? effectiveUrl,
        transcript,
        videoFilePath: meta.isAudioOnly ? null : tempMediaPath,
        includePreviewWithTranscript: archiveState === 'archived',
        signal,
        onProgress,
      },
      {
        casStore: rt.deps.casStore,
        ffmpegService: rt.deps.ffmpegService,
        tempDir: rt.tempDir,
      },
    );
    const contentMd = built.contentMd;
    ingestedHashes.push(...built.extraAssetHashes);
    if (signal.aborted) return await cancelAndReclaim();

    if (
      input.commitTarget?.targetMode === 'overwrite' &&
      !transcript.segments.length &&
      !built.extraAssetHashes.length
    ) {
      await reclaimIngested();
      return err(
        createAppError(
          'INVALID_INPUT',
          transcript.diagnostic || '没有可用字幕或画面，已保留原笔记',
          { retryable: true },
        ),
      );
    }

    const asset = buildClippedVideoAsset({
      mediaId: targetMediaId,
      meta,
      platform,
      effectiveUrl,
      tempMediaPath,
      effectiveDurationSec,
      effectiveWidth,
      effectiveHeight,
      archiveState,
      mediaBlobHash,
      posterBlobHash,
    });
    const assetHashes = [...new Set(ingestedHashes)];
    const committedRes = await commit({
      frames: built.frames,
      segments: [...transcript.segments],
      url,
      meta,
      platform,
      contentMd,
      asset,
      assetHashes,
      commitTarget: input.commitTarget,
      signal,
    });
    if (!committedRes.ok) {
      await reclaimIngested();
      return committedRes;
    }
    documentCommitted = true;
    return committedRes;
  } catch (error: unknown) {
    if (!documentCommitted) {
      await reclaimIngested();
    }
    if (signal.aborted) {
      return err(createAppError('FORBIDDEN', '视频剪藏已取消', { retryable: true }));
    }
    return err(
      createAppError('INTERNAL_ERROR', error instanceof Error ? error.message : '视频剪藏失败', {
        retryable: true,
        cause: error,
      }),
    );
  } finally {
    if (tempMediaPath) {
      await rm(tempMediaPath, { force: true }).catch(() => undefined);
    }
  }
}
