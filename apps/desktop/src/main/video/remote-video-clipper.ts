import { rm } from 'node:fs/promises';
import {
  classifyClipUrl,
  createAppError,
  err,
  evaluateVideoAutoArchive,
  ok,
  resolveEffectiveSyncPolicy,
  type AppError,
  type MediaAsset,
  type Result,
  type SyncPolicy,
  type VideoAutoArchiveAction,
} from '@clipopo/shared';
import { isSafeExternalUrl } from '../clip/capturer-security.js';
import type { LocalDocument } from '../db/types.js';
import { reclaimUnreferencedBlobsNow } from '../storage/blob-gc.js';
import { processDirectAudioSource } from './remote-audio-download.js';
import {
  buildSourceKey,
  type RemoteVideoRunOptions,
  type RemoteVideoRuntime,
} from './remote-video-embedded.js';
import {
  buildSourceFromBrowserCapture,
  processCapturedVideoSource,
} from './remote-media-materializer.js';
import { pickVideoSourceResolver, type VideoTraceCallback } from './resolvers/registry.js';
import {
  buildVideoNoteContent,
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-transcript-resolver.js';
import type { YtDlpRequestOptions } from './ytdlp-service.js';

export interface ClipVideoUrlInput {
  readonly taskId: string;
  readonly url: string;
  readonly syncPolicy?: SyncPolicy;
  readonly forceArchive?: boolean;
}

export interface ClipVideoUrlRuntime extends RemoteVideoRuntime {
  readonly buildYtDlpOptsWithProgress: (
    url: string,
    refererUrl?: string,
    signal?: AbortSignal,
    onProgress?: VideoProgressCallback,
  ) => Promise<YtDlpRequestOptions>;
  readonly resolveTranscriptWithTrace: (params: {
    readonly taskId: string;
    readonly url: string;
    readonly platform: string;
    readonly videoId?: string;
    readonly durationSec?: number;
    readonly allowAsr: boolean;
    readonly ytDlpOpts: YtDlpRequestOptions;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: VideoTraceCallback;
  }) => Promise<ResolvedTranscript>;
}

export async function runClipVideoUrl(
  rt: ClipVideoUrlRuntime,
  input: ClipVideoUrlInput,
  runOptions?: RemoteVideoRunOptions,
): Promise<Result<LocalDocument, AppError>> {
  const url = input.url.trim();
  if (!isSafeExternalUrl(url)) {
    return err(
      createAppError('INVALID_INPUT', '仅支持安全的公网 http/https 视频链接', { retryable: false }),
    );
  }
  const { signal, onProgress, onTrace } = runOptions ?? {};
  const route = classifyClipUrl(url);
  const resolver = pickVideoSourceResolver(url, route);
  const settings = rt.deps.settingsStore.getSettings();
  const llmConfig = rt.deps.settingsStore.getResolvedLlmConfig(true);
  const asrConfig = rt.deps.settingsStore.getResolvedAsrConfig(true);
  const ytDlpOpts = await rt.buildYtDlpOptsWithProgress(url, undefined, signal, onProgress);

  onProgress?.('probing', '正在探测媒体元数据...');
  const browserCaptureFn = rt.deps.captureViaBrowser
    ? (targetUrl: string) => rt.deps.captureViaBrowser!({ url: targetUrl, signal, onProgress })
    : undefined;
  let metaRes = await resolver.resolveMetadata({
    url,
    route,
    ytDlp: rt.deps.ytDlp,
    ytDlpOpts,
    getCookieHeader: rt.getCookieHeader,
    captureViaBrowser: browserCaptureFn,
    logger: rt.deps.logger,
    signal,
    onTrace,
  });
  if (!metaRes.ok && !signal?.aborted && resolver.id !== 'douyin' && browserCaptureFn) {
    onTrace?.('probing', 'l2_browser_fallback', `直连解析失败，尝试内置浏览器 L2 捕获`);
    const capRes = await browserCaptureFn(url);
    if (capRes.ok) {
      metaRes = ok(buildSourceFromBrowserCapture(capRes.value, route));
    }
  }
  if (!metaRes.ok) return metaRes;
  const meta = metaRes.value;
  const platform = meta.platform;
  const videoId = meta.videoId;
  const effectiveUrl = meta.normalizedUrl;
  const sourceKey = buildSourceKey(effectiveUrl, platform, videoId);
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
  const cancelAndReclaim = async (): Promise<Result<LocalDocument, AppError>> => {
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
  const extraAssetHashes: string[] = [];
  let documentCommitted = false;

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
      const audioOut = await processDirectAudioSource(
        {
          taskId: input.taskId,
          meta,
          sourceKey,
          shouldArchive: decision.action === 'archive',
          allowAsr: settings.preset !== 'lightweight' || Boolean(input.forceArchive),
          asrConfig,
          signal,
          onProgress,
          onTrace,
        },
        {
          tempDir: rt.tempDir,
          casStore: rt.deps.casStore,
          ffmpegService: rt.deps.ffmpegService,
          transcriptCache: rt.deps.transcriptCache,
          createAsr: rt.createAsr,
          logger: rt.deps.logger,
        },
      );
      tempMediaPath = audioOut.tempMediaPath;
      mediaBlobHash = audioOut.mediaBlobHash;
      if (mediaBlobHash) ingestedHashes.push(mediaBlobHash);
      if (audioOut.archiveState !== 'metadata_only') archiveState = audioOut.archiveState;
      transcript = audioOut.transcript;
    } else if (meta.directVideoUrl || meta.dashPair) {
      const capOut = await processCapturedVideoSource(
        {
          taskId: input.taskId,
          meta,
          sourceKey,
          shouldArchive: decision.action === 'archive',
          allowAsr: settings.preset !== 'lightweight' || Boolean(input.forceArchive),
          asrConfig,
          signal,
          onProgress,
          onTrace,
        },
        {
          tempDir: rt.tempDir,
          casStore: rt.deps.casStore,
          ffmpegService: rt.deps.ffmpegService,
          toolchain: rt.deps.toolchain,
          transcriptCache: rt.deps.transcriptCache,
          createAsr: rt.createAsr,
          logger: rt.deps.logger,
        },
      );
      tempMediaPath = capOut.tempMediaPath;
      mediaBlobHash = capOut.mediaBlobHash;
      effectiveDurationSec = effectiveDurationSec ?? capOut.probed?.durationSec;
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
      transcript = await rt.resolveTranscriptWithTrace({
        taskId: input.taskId,
        url: ytTargetUrl,
        platform,
        videoId,
        durationSec: meta.durationSec,
        allowAsr: settings.preset !== 'lightweight' || Boolean(input.forceArchive),
        ytDlpOpts: ytWithReferer,
        signal,
        onProgress,
        onTrace,
      });

      const shouldDownloadVideo =
        decision.action === 'archive' ||
        (decision.action === 'download_and_discard' &&
          Boolean(llmConfig) &&
          transcript.segments.length > 0);
      if (shouldDownloadVideo && !signal?.aborted) {
        const dl = await rt.downloadAndIngestVideo(
          ytTargetUrl,
          `${input.taskId}-video`,
          settings.safetyValves.qualityCap,
          ytWithReferer,
          decision.action === 'archive',
          onProgress,
        );
        tempMediaPath = dl.tempPath;
        if (decision.action === 'archive') {
          mediaBlobHash = dl.blobHash;
          archiveState = dl.blobHash ? 'archived' : 'failed';
        }
        if (mediaBlobHash) ingestedHashes.push(mediaBlobHash);
        if (mediaBlobHash && transcript.segments.length > 0 && transcript.source !== 'none') {
          rt.deps.transcriptCache.set({
            sourceKey: `media:${mediaBlobHash}`,
            sourceType: transcript.source,
            language: transcript.language,
            segments: transcript.segments,
          });
        }
      }
    }

    if (signal?.aborted) return await cancelAndReclaim();

    const built = await buildVideoNoteContent(
      {
        taskId: input.taskId,
        title: meta.title,
        mediaId: 'v1',
        durationSec: effectiveDurationSec,
        sourceUrl: meta.webpageUrl ?? effectiveUrl,
        transcript,
        noteStyle: settings.noteStyle,
        videoFilePath: meta.isAudioOnly ? null : tempMediaPath,
        llmConfig,
        signal,
        onProgress,
        onTrace,
      },
      {
        casStore: rt.deps.casStore,
        ffmpegService: rt.deps.ffmpegService,
        createLlm: rt.createLlm,
        logger: rt.deps.logger,
        tempDir: rt.tempDir,
      },
    );
    const contentMd = built.contentMd;
    extraAssetHashes.push(...built.extraAssetHashes);
    ingestedHashes.push(...built.extraAssetHashes);
    if (signal?.aborted) return await cancelAndReclaim();

    const mimeType = meta.isAudioOnly
      ? tempMediaPath?.endsWith('.m4a')
        ? 'audio/mp4'
        : 'audio/mpeg'
      : 'video/mp4';
    const asset: MediaAsset = {
      id: 'v1',
      kind: meta.isAudioOnly ? 'audio' : 'video',
      provider: platform,
      sourceUrl: meta.webpageUrl ?? effectiveUrl,
      title: meta.title,
      mimeType,
      ...(effectiveDurationSec !== undefined ? { durationSec: effectiveDurationSec } : {}),
      ...(effectiveWidth !== undefined ? { width: effectiveWidth } : {}),
      ...(effectiveHeight !== undefined ? { height: effectiveHeight } : {}),
      ...(meta.thumbnailUrl ? { posterUrl: meta.thumbnailUrl } : {}),
      role: 'content',
      archiveState,
      blobHash: mediaBlobHash,
      posterBlobHash,
      status: mediaBlobHash ? 'local' : 'remote_only',
    };
    const assetHashes = [...new Set([...ingestedHashes, ...extraAssetHashes])];
    const requestedPolicy: SyncPolicy = input.syncPolicy ?? 'inherit';
    const effective = resolveEffectiveSyncPolicy(
      requestedPolicy,
      rt.deps.localStore.getDefaultSyncPolicy(),
    );
    const doc = rt.deps.localStore.createDocument({
      kind: 'video_note',
      title: meta.title,
      contentMd,
      tags: [],
      sourceUrl: meta.webpageUrl ?? url,
      author: meta.uploader ?? null,
      clipRule: `video:${platform}`,
      assetHashes,
      mediaManifest: [asset],
      syncPolicy: requestedPolicy,
    });
    documentCommitted = true;

    await rt.deps.mdMirror.syncDocument(doc);
    if (effective === 'cloud_sync') rt.deps.onDocumentChanged?.();
    return ok(doc);
  } catch (error: unknown) {
    if (!documentCommitted) {
      await reclaimIngested();
    }
    if (signal?.aborted) {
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
