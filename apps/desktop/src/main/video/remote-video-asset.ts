import {
  createAppError,
  err,
  ok,
  type AppError,
  type MediaAsset,
  type Result,
} from '@clipopo/shared';
import type { ReparseTargetMode } from '../../shared/ipc.js';
import type { LocalDocument } from '../db/types.js';
import { reclaimUnreferencedBlobsNow } from '../storage/blob-gc.js';
import type { RemoteVideoRuntime } from './remote-video-types.js';
import { buildSourceFromBrowserCapture } from './remote-media-materializer.js';
import {
  pickVideoSourceResolver,
  type ResolvedVideoSource,
  type VideoTraceCallback,
} from './resolvers/registry.js';
import type { VideoProgressCallback } from './video-transcript-resolver.js';
import type { YtDlpRequestOptions } from './ytdlp-service.js';
import type { ClipUrlRouteResult } from '@clipopo/shared';

export interface VideoCommitTarget {
  readonly docId: string;
  readonly baselineContentMd: string;
  readonly baselineTitle: string;
  readonly baselineMediaHash: string | null | undefined;
  readonly targetMode: ReparseTargetMode;
}

export async function resolveVideoSourceWithFallback(
  rt: RemoteVideoRuntime,
  params: {
    readonly url: string;
    readonly route: ClipUrlRouteResult;
    readonly ytDlpOpts: YtDlpRequestOptions;
    readonly post?: MediaAsset;
    readonly reportGates: boolean;
    readonly signal: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: VideoTraceCallback;
  },
): Promise<Result<ResolvedVideoSource, AppError>> {
  const { url, route, ytDlpOpts, signal, onProgress, onTrace, reportGates } = params;
  const { post } = params;
  if (post) {
    return ok({
      normalizedUrl: url,
      platform: 'xiaohongshu',
      title: post.title || '小红书视频',
      durationSec: post.durationSec,
      thumbnailUrl: post.posterUrl,
      directVideoUrl: post.sourceUrl,
    });
  }
  const resolver = pickVideoSourceResolver(url, route);
  const browserCaptureFn = rt.deps.captureViaBrowser
    ? (targetUrl: string) =>
        rt.deps.captureViaBrowser!({ url: targetUrl, signal, onProgress, reportGates })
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
  if (!metaRes.ok && !signal.aborted) {
    rt.deps.logger.warn('primary video source resolver failed', {
      resolver: resolver.id,
      url,
      code: metaRes.error.code,
      message: metaRes.error.message,
    });
    onTrace?.('probing', `${resolver.id}_error`, metaRes.error.message);
    if (resolver.id !== 'douyin' && resolver.id !== 'youtube' && browserCaptureFn) {
      onTrace?.('probing', 'l2_browser_fallback', '直连解析失败，尝试内置浏览器 L2 捕获');
      const capRes = await browserCaptureFn(url);
      if (capRes.ok) {
        metaRes = ok(buildSourceFromBrowserCapture(capRes.value, route));
      }
    }
  }
  return metaRes;
}

export function buildClippedVideoAsset(params: {
  readonly mediaId?: string;
  readonly meta: ResolvedVideoSource;
  readonly platform: string;
  readonly effectiveUrl: string;
  readonly tempMediaPath: string | null;
  readonly effectiveDurationSec?: number;
  readonly effectiveWidth?: number;
  readonly effectiveHeight?: number;
  readonly archiveState: MediaAsset['archiveState'];
  readonly mediaBlobHash: string | null;
  readonly posterBlobHash: string | null;
}): MediaAsset {
  const { meta } = params;
  const mimeType = meta.isAudioOnly
    ? params.tempMediaPath?.endsWith('.m4a')
      ? 'audio/mp4'
      : 'audio/mpeg'
    : 'video/mp4';
  return {
    id: params.mediaId ?? 'v1',
    kind: meta.isAudioOnly ? 'audio' : 'video',
    provider: params.platform,
    sourceUrl: meta.webpageUrl ?? params.effectiveUrl,
    title: meta.title,
    mimeType,
    ...(params.effectiveDurationSec !== undefined
      ? { durationSec: params.effectiveDurationSec }
      : {}),
    ...(params.effectiveWidth !== undefined ? { width: params.effectiveWidth } : {}),
    ...(params.effectiveHeight !== undefined ? { height: params.effectiveHeight } : {}),
    ...(meta.thumbnailUrl ? { posterUrl: meta.thumbnailUrl } : {}),
    role: 'content',
    archiveState: params.archiveState,
    blobHash: params.mediaBlobHash,
    posterBlobHash: params.posterBlobHash,
    status: params.mediaBlobHash ? 'local' : 'remote_only',
  };
}

export async function commitClippedVideoDocument(
  rt: RemoteVideoRuntime,
  params: {
    readonly url: string;
    readonly meta: ResolvedVideoSource;
    readonly platform: string;
    readonly contentMd: string;
    readonly asset: MediaAsset;
    readonly assetHashes: readonly string[];
    readonly commitTarget?: VideoCommitTarget;
    readonly signal: AbortSignal;
  },
): Promise<Result<LocalDocument, AppError>> {
  const { url, meta, platform, contentMd, asset, assetHashes, commitTarget } = params;

  if (!commitTarget) {
    const doc = await rt.deps.documents.create({
      kind: 'video_note',
      title: meta.title,
      contentMd,
      tags: [],
      sourceUrl: meta.webpageUrl ?? url,
      author: meta.uploader ?? null,
      clipRule: `video:${platform}`,
      assetHashes,
      mediaManifest: [asset],
    });
    return ok(doc);
  }

  const existing = rt.deps.localStore.getDocument(commitTarget.docId);
  if (!existing || existing.deletedAt) {
    return err(createAppError('NOT_FOUND', '原视频笔记已删除', { retryable: false }));
  }
  const changed = (doc: LocalDocument) =>
    doc.contentMd !== commitTarget.baselineContentMd ||
    doc.title !== commitTarget.baselineTitle ||
    doc.mediaManifest[0]?.blobHash !== commitTarget.baselineMediaHash;
  if (changed(existing)) {
    return err(
      createAppError('CONFLICT', '原笔记在解析期间已变更，为保护修改已停止写入', {
        retryable: true,
      }),
    );
  }

  if (commitTarget.targetMode === 'copy') {
    const copy = await rt.deps.documents.create({
      kind: 'video_note',
      title: `${meta.title || existing.title}（重新解析）`,
      contentMd,
      tags: [...existing.tags],
      folderPath: existing.folderPath,
      sourceUrl: meta.webpageUrl ?? url,
      author: meta.uploader ?? existing.author,
      publishedAt: existing.publishedAt,
      clipRule: `video:${platform}`,
      assetHashes,
      mediaManifest: [asset],
    });
    return ok(copy);
  }

  let finalAsset = asset;
  const mergedHashes = new Set(assetHashes);
  const existingAsset = existing.mediaManifest[0];
  if (!asset.blobHash && existingAsset?.blobHash) {
    const preservedPath = await rt.deps.casStore.getExistingBlobFilePath(existingAsset.blobHash);
    params.signal.throwIfAborted();
    const archivedInCloud =
      rt.deps.localStore.getCloudDocument(existing.id)?.mediaManifest[0]?.blobHash ===
      existingAsset.blobHash;
    if (archivedInCloud || preservedPath) {
      finalAsset = {
        ...asset,
        blobHash: existingAsset.blobHash,
        status: 'local',
        archiveState: 'archived',
      };
      mergedHashes.add(existingAsset.blobHash);
    }
  }
  if (!finalAsset.posterBlobHash && existingAsset?.posterBlobHash) {
    finalAsset = { ...finalAsset, posterBlobHash: existingAsset.posterBlobHash };
    mergedHashes.add(existingAsset.posterBlobHash);
  }

  const previousAssetHashes = [...existing.assetHashes];
  let conflictError: AppError | null = null;
  const updated = await rt.deps.documents.update(commitTarget.docId, (latest) => {
    if (changed(latest)) {
      conflictError = createAppError(
        'CONFLICT',
        '原笔记在解析期间已变更，为保护修改已停止覆盖；可选择另存为新副本',
        { retryable: true },
      );
      return null;
    }
    return {
      title: meta.title || latest.title,
      contentMd,
      sourceUrl: meta.webpageUrl ?? url,
      author: meta.uploader ?? latest.author,
      clipRule: `video:${platform}`,
      mediaManifest: [finalAsset],
      assetHashes: [...mergedHashes],
    };
  });

  if (conflictError) {
    return err(conflictError);
  }
  if (!updated) {
    return err(createAppError('NOT_FOUND', '原视频笔记已删除', { retryable: false }));
  }

  if (previousAssetHashes.length > 0) {
    await reclaimUnreferencedBlobsNow({
      localStore: rt.deps.localStore,
      casStore: rt.deps.casStore,
      logger: rt.deps.logger,
      hashes: previousAssetHashes,
    });
  }
  return ok(updated);
}
