import { rm } from 'node:fs/promises';
import {
  classifyClipUrl,
  createAppError,
  err,
  evaluateVideoAutoArchive,
  ok,
  type AppError,
  type MediaAsset,
  type Result,
  type VideoAutoArchiveAction,
} from '@clipopo/shared';
import { mutationSignal, publishDocument } from '../document-mutations.js';
import { isSafeExternalUrl } from '../clip/capturer-security.js';
import type { ImageFetcher } from '../clip/clip-session.js';
import type { LocalDocument } from '../db/types.js';
import { reclaimUnreferencedBlobsNow } from '../storage/blob-gc.js';
import { toByteStream, type CasBlobStore } from '../storage/cas-blob-store.js';
import { DEFAULT_HARD_MEDIA_DOWNLOAD_BYTES } from './safe-media-fetch.js';
import type {
  BackfillEmbeddedVideoInput,
  RemoteVideoRunOptions,
  RemoteVideoRunnerDeps,
  RemoteVideoRuntime,
} from './remote-video-types.js';
import { releaseArchivedVideoFromDocument } from './video-attach-local.js';
import { buildCanonicalVideoSourceKey } from './video-key-normalizer.js';
import { buildVideoNoteContent } from './video-transcript-resolver.js';

export type {
  BackfillEmbeddedVideoInput,
  RemoteVideoRunOptions,
  RemoteVideoRunnerDeps,
  RemoteVideoRuntime,
};

export function isHttpUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw.trim());
}

export function buildSourceKey(url: string, platform: string, videoId?: string): string {
  return buildCanonicalVideoSourceKey(url, platform, videoId);
}

function isPlaceholderVideoNoteContent(contentMd: string): boolean {
  return /^!\[[^\n]*\]\(media:\/\/[^)\n]+\)\n\n(?:> 时长：[\d:]+\n)?> 转写来源：暂无字幕\n(?:> 来源：\[原链接\]\([^\n]+\)\n)?\n## 字幕与时间轴\n\n暂无可用字幕或转写内容。(?:（原因：[^）\n]*）)?$/.test(
    contentMd.trim(),
  );
}

export async function archiveRemotePoster(
  imageFetcher: Pick<ImageFetcher, 'fetchImage'>,
  casStore: Pick<CasBlobStore, 'ingest'>,
  thumbnailUrl: string | undefined,
  refererUrl: string,
): Promise<string | null> {
  if (!thumbnailUrl || !isHttpUrl(thumbnailUrl)) return null;
  const fetched = await imageFetcher.fetchImage(thumbnailUrl, refererUrl);
  if (!fetched) return null;
  const ingested = await casStore.ingest({
    kind: 'byte_stream',
    mimeType: fetched.mimeType,
    stream: toByteStream(fetched.data),
  });
  return ingested.ok ? ingested.value.hash : null;
}

async function persistDocAndNotify(
  rt: RemoteVideoRuntime,
  updated: LocalDocument | null,
): Promise<Result<LocalDocument, AppError>> {
  if (!updated) {
    return err(createAppError('NOT_FOUND', '文档已删除', { retryable: false }));
  }
  await publishDocument(rt.deps, updated);
  return ok(updated);
}

export async function runEmbeddedVideoBackfill(
  rt: RemoteVideoRuntime,
  input: BackfillEmbeddedVideoInput,
  runOptions?: RemoteVideoRunOptions,
): Promise<Result<LocalDocument, AppError>> {
  const doc = rt.deps.localStore.getDocument(input.docId);
  if (!doc || doc.deletedAt) {
    return err(createAppError('NOT_FOUND', '文档不存在', { retryable: false }));
  }
  const targetIdx = doc.mediaManifest.findIndex((m) => m.id === input.mediaId);
  const asset = targetIdx >= 0 ? doc.mediaManifest[targetIdx] : undefined;
  if (!asset) {
    return err(createAppError('NOT_FOUND', '未找到对应的视频资源', { retryable: false }));
  }

  const signal = mutationSignal(rt.deps.localStore, runOptions?.signal);
  const { onProgress, onTrace } = runOptions ?? {};
  const updateAsset = (
    patch: Partial<MediaAsset>,
    noteContentMd?: string,
  ): Promise<Result<LocalDocument, AppError>> => {
    if (signal.aborted)
      return Promise.resolve(
        err(createAppError('FORBIDDEN', '视频回填已取消', { retryable: true })),
      );
    const updated = rt.deps.localStore.updateDocumentAtomic(doc.id, (latest) => {
      const idx = latest.mediaManifest.findIndex((m) => m.id === input.mediaId);
      const current = idx >= 0 ? latest.mediaManifest[idx] : undefined;
      if (!current) return null;
      const mergedAsset: MediaAsset = {
        ...current,
        ...patch,
        ...(patch.blobHash === undefined && current.blobHash
          ? {
              blobHash: current.blobHash,
              status: current.status,
              archiveState: current.archiveState,
            }
          : {}),
      };
      const manifest = latest.mediaManifest.map((m, i) => (i === idx ? mergedAsset : m));
      const writeNote =
        noteContentMd !== undefined &&
        latest.localRev === doc.localRev &&
        latest.contentMd === doc.contentMd;
      return {
        mediaManifest: manifest,
        ...(writeNote ? { contentMd: noteContentMd } : {}),
      };
    });
    return persistDocAndNotify(rt, updated);
  };

  if (!isSafeExternalUrl(asset.sourceUrl)) {
    rt.deps.logger.warn('blocked unsafe embedded video url before backfill', {
      docId: doc.id,
      mediaId: asset.id,
      sourceUrl: asset.sourceUrl,
    });
    return updateAsset({ archiveState: 'failed' });
  }
  const settings = rt.deps.settingsStore.getSettings();
  const ytDlpOpts = await rt.buildYtDlpOpts(asset.sourceUrl, doc.sourceUrl ?? undefined, signal);

  onProgress?.('probing', '正在探测视频元数据...');
  const metaRes = await rt.deps.ytDlp.dumpMetadata(asset.sourceUrl, ytDlpOpts);
  if (!metaRes.ok) {
    rt.deps.logger.warn('embedded video probe failed, marking failed gracefully', {
      docId: doc.id,
      mediaId: asset.id,
      code: metaRes.error.code,
      message: metaRes.error.message,
    });
    return updateAsset({ archiveState: 'failed' });
  }

  const meta = metaRes.value;
  const contentVideoCountInPage = doc.mediaManifest.filter(
    (m) => (m.kind === 'video' || m.kind === 'embed') && m.role !== 'decorative',
  ).length;
  const decision = input.forceArchive
    ? { action: 'archive' as VideoAutoArchiveAction }
    : evaluateVideoAutoArchive({
        preset: settings.preset,
        role: asset.role ?? 'content',
        contentVideoCountInPage,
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

  const posterBlobHash =
    asset.posterBlobHash ?? (await rt.archivePoster(meta.thumbnailUrl, asset.sourceUrl));
  if (!asset.posterBlobHash && posterBlobHash) {
    ingestedHashes.push(posterBlobHash);
  }
  const basePatch: Partial<MediaAsset> = {
    title: asset.title || meta.title,
    ...(meta.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
    ...(meta.thumbnailUrl && !asset.posterUrl ? { posterUrl: meta.thumbnailUrl } : {}),
    ...(posterBlobHash ? { posterBlobHash } : {}),
  };

  if (decision.action === 'needs_confirm') {
    return updateAsset({ ...basePatch, archiveState: 'needs_confirm' });
  }

  let patch: Partial<MediaAsset> = { ...basePatch, archiveState: 'metadata_only' };
  let tempVideoPath: string | null = null;
  let committed = false;
  const downloadMaxBytes = input.forceArchive
    ? DEFAULT_HARD_MEDIA_DOWNLOAD_BYTES
    : settings.safetyValves.maxAutoArchiveBytes;
  try {
    if (decision.action === 'archive' && !signal.aborted) {
      const dl = await rt.downloadAndIngestVideo(
        asset.sourceUrl,
        `${input.taskId}-emb`,
        settings.safetyValves.qualityCap,
        { ...ytDlpOpts, maxFilesizeBytes: downloadMaxBytes },
        true,
        onProgress,
      );
      tempVideoPath = dl.tempPath;
      if (dl.blobHash) {
        ingestedHashes.push(dl.blobHash);
      }
      patch = dl.blobHash
        ? {
            ...basePatch,
            kind: 'video',
            mimeType: 'video/mp4',
            blobHash: dl.blobHash,
            status: 'local',
            archiveState: 'archived',
          }
        : { ...basePatch, archiveState: 'failed' };
    }

    signal.throwIfAborted();
    let noteContentMd: string | undefined;
    if (
      doc.kind === 'video_note' &&
      doc.localRev === 1 &&
      isPlaceholderVideoNoteContent(doc.contentMd)
    ) {
      const route = classifyClipUrl(asset.sourceUrl);
      const transcript = await rt.resolveTranscriptForUrl({
        taskId: input.taskId,
        url: asset.sourceUrl,
        platform: route.kind === 'video' ? route.platform : (asset.provider ?? 'generic'),
        videoId: route.kind === 'video' ? route.videoId : undefined,
        allowAsr: true,
        ytDlpOpts,
        signal,
        onProgress,
      });
      signal.throwIfAborted();
      if (transcript.segments.length > 0) {
        if (patch.blobHash && transcript.source !== 'none') {
          rt.deps.transcriptCache.set({
            sourceKey: `media:${patch.blobHash}`,
            sourceType: transcript.source,
            language: transcript.language,
            segments: transcript.segments,
          });
        }
        const built = await buildVideoNoteContent(
          {
            taskId: input.taskId,
            title: asset.title || meta.title,
            mediaId: asset.id,
            durationSec: meta.durationSec,
            sourceUrl: asset.sourceUrl,
            transcript,
            noteStyle: settings.noteStyle,
            videoFilePath: tempVideoPath,
            llmConfig: rt.deps.settingsStore.getResolvedLlmConfig(true),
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
        ingestedHashes.push(...built.extraAssetHashes);
        signal.throwIfAborted();
        noteContentMd = built.contentMd;
      }
    }
    const saved = await updateAsset(patch, noteContentMd);
    committed = saved.ok;
    if (!committed) {
      await reclaimIngested();
    }
    return saved;
  } catch (error: unknown) {
    if (!committed) {
      await reclaimIngested();
    }
    if (signal.aborted) {
      return err(createAppError('FORBIDDEN', '视频回填已取消', { retryable: true }));
    }
    return err(
      createAppError('INTERNAL_ERROR', error instanceof Error ? error.message : '视频回填失败', {
        retryable: true,
        cause: error,
      }),
    );
  } finally {
    if (tempVideoPath) {
      await rm(tempVideoPath, { force: true }).catch(() => undefined);
    }
  }
}

export function runReleaseArchivedVideo(
  rt: RemoteVideoRuntime,
  input: { readonly docId: string; readonly mediaId: string },
): Promise<Result<LocalDocument, AppError>> {
  return releaseArchivedVideoFromDocument(
    {
      localStore: rt.deps.localStore,
      casStore: rt.deps.casStore,
      mdMirror: rt.deps.mdMirror,
      logger: rt.deps.logger,
      onDocumentChanged: rt.deps.onDocumentChanged,
    },
    input,
  );
}
