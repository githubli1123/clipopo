import { rm } from 'node:fs/promises';
import {
  buildEmbeddedVideoDetailsBlock,
  type AsrPort,
  type LlmPort,
  type LoggerPort,
} from '@clipopo/core';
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
  type VideoAutoArchiveAction,
} from '@clipopo/shared';
import type { VideoJobStage } from '../../shared/ipc.js';
import type { ImageFetcher } from '../clip/clip-session.js';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import { reclaimUnreferencedBlobsNow } from '../storage/blob-gc.js';
import { toByteStream, type CasBlobStore } from '../storage/cas-blob-store.js';
import type { FfmpegService } from './ffmpeg-service.js';
import type { OpenAiAsrConfig, OpenAiLlmConfig } from './openai-providers.js';
import type { VideoSettingsStore } from './video-settings-store.js';
import {
  buildVideoNoteContent,
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-transcript-resolver.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import type { YtDlpRequestOptions, YtDlpService } from './ytdlp-service.js';

export interface RemoteVideoRunnerDeps {
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly mdMirror: MdMirrorService;
  readonly ytDlp: Pick<
    YtDlpService,
    'dumpMetadata' | 'downloadSubtitles' | 'downloadVideo' | 'downloadAudio'
  >;
  readonly ffmpegService: Pick<
    FfmpegService,
    | 'extractKeyframeAt'
    | 'extractEmbeddedSubtitle'
    | 'extractMonoAudio'
    | 'splitAudioIntoChunks'
    | 'probeMedia'
  >;
  readonly imageFetcher: Pick<ImageFetcher, 'fetchImage'>;
  readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'>;
  readonly settingsStore: Pick<
    VideoSettingsStore,
    'getSettings' | 'getProxyUrl' | 'getResolvedLlmConfig' | 'getResolvedAsrConfig'
  >;
  readonly logger: LoggerPort;
  readonly tempDir?: string;
  readonly getCookieHeader?: (url: string) => Promise<string>;
  readonly exportNetscapeCookies?: (url: string) => Promise<string | null>;
  readonly createLlm?: (config: OpenAiLlmConfig) => LlmPort;
  readonly createAsr?: (config: OpenAiAsrConfig) => AsrPort;
  readonly onDocumentChanged?: () => void;
}

export interface RemoteVideoRuntime {
  readonly deps: RemoteVideoRunnerDeps;
  readonly tempDir: string;
  readonly getCookieHeader: (url: string) => Promise<string>;
  readonly createLlm: (config: OpenAiLlmConfig) => LlmPort;
  readonly createAsr: (config: OpenAiAsrConfig) => AsrPort;
  readonly buildYtDlpOpts: (
    url: string,
    refererUrl?: string,
    signal?: AbortSignal,
  ) => Promise<YtDlpRequestOptions>;
  readonly archivePoster: (
    thumbnailUrl: string | undefined,
    refererUrl: string,
  ) => Promise<string | null>;
  readonly downloadAndIngestVideo: (
    url: string,
    filePrefix: string,
    qualityCap: '720p' | '1080p' | 'best',
    ytDlpOpts: YtDlpRequestOptions,
    shouldIngest: boolean,
    onProgress?: VideoProgressCallback,
  ) => Promise<{
    readonly tempPath: string | null;
    readonly blobHash: string | null;
    readonly failed: boolean;
  }>;
  readonly resolveTranscriptForUrl: (params: {
    readonly taskId: string;
    readonly url: string;
    readonly platform: string;
    readonly videoId?: string;
    readonly allowAsr: boolean;
    readonly ytDlpOpts: YtDlpRequestOptions;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
  }) => Promise<ResolvedTranscript>;
}

export interface BackfillEmbeddedVideoInput {
  readonly taskId: string;
  readonly docId: string;
  readonly mediaId: string;
  readonly forceArchive?: boolean;
}

export interface RemoteVideoRunOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: VideoProgressCallback;
  readonly onTrace?: (stage: VideoJobStage, method: string, detail: string) => void;
}

export function isHttpUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw.trim());
}

export function buildSourceKey(url: string, platform: string, videoId?: string): string {
  return platform === 'bilibili' && videoId ? `bili:${videoId}` : `url:${url}`;
}

export function escapeSummaryTitle(raw: string): string {
  return raw.replace(/</g, '&lt;').replace(/>/g, '&gt;').trim() || '视频';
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
  await rt.deps.mdMirror.syncDocument(updated);
  const effective = resolveEffectiveSyncPolicy(
    updated.syncPolicy,
    rt.deps.localStore.getDefaultSyncPolicy(),
  );
  if (effective === 'cloud_sync') {
    rt.deps.onDocumentChanged?.();
  }
  return ok(updated);
}

export async function runEmbeddedVideoBackfill(
  rt: RemoteVideoRuntime,
  input: BackfillEmbeddedVideoInput,
  runOptions?: RemoteVideoRunOptions,
): Promise<Result<LocalDocument, AppError>> {
  const doc = rt.deps.localStore.getDocument(input.docId);
  if (!doc) {
    return err(createAppError('NOT_FOUND', '文档不存在', { retryable: false }));
  }
  const targetIdx = doc.mediaManifest.findIndex((m) => m.id === input.mediaId);
  const asset = targetIdx >= 0 ? doc.mediaManifest[targetIdx] : undefined;
  if (!asset) {
    return err(createAppError('NOT_FOUND', '未找到对应的视频资源', { retryable: false }));
  }

  const updateAsset = (
    patch: Partial<MediaAsset>,
    nextContentMd?: string,
  ): Promise<Result<LocalDocument, AppError>> => {
    const manifest = doc.mediaManifest.map((m, i) => (i === targetIdx ? { ...m, ...patch } : m));
    const updated = rt.deps.localStore.updateDocument(doc.id, {
      mediaManifest: manifest,
      ...(nextContentMd !== undefined ? { contentMd: nextContentMd } : {}),
    });
    return persistDocAndNotify(rt, updated);
  };

  const { signal, onProgress } = runOptions ?? {};
  const settings = rt.deps.settingsStore.getSettings();
  const ytDlpOpts = await rt.buildYtDlpOpts(asset.sourceUrl, doc.sourceUrl ?? undefined, signal);

  onProgress?.('probing', '正在探测内嵌视频信息...');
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

  const posterBlobHash =
    asset.posterBlobHash ?? (await rt.archivePoster(meta.thumbnailUrl, asset.sourceUrl));
  const basePatch: Partial<MediaAsset> = {
    title: asset.title || meta.title,
    ...(meta.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
    ...(meta.thumbnailUrl && !asset.posterUrl ? { posterUrl: meta.thumbnailUrl } : {}),
    ...(posterBlobHash ? { posterBlobHash } : {}),
  };

  if (decision.action === 'needs_confirm' && !input.forceArchive) {
    return updateAsset({ ...basePatch, archiveState: 'needs_confirm' });
  }

  const route = classifyClipUrl(asset.sourceUrl);
  const platform = route.kind === 'video' ? route.platform : (asset.provider ?? 'generic');
  const videoId = route.kind === 'video' ? route.videoId : undefined;
  const allowNotes = settings.preset !== 'lightweight' || Boolean(input.forceArchive);
  const transcript: ResolvedTranscript = allowNotes
    ? await rt.resolveTranscriptForUrl({
        taskId: input.taskId,
        url: asset.sourceUrl,
        platform,
        videoId,
        allowAsr: true,
        ytDlpOpts,
        signal,
        onProgress,
      })
    : { source: 'none', language: null, segments: [] };

  let nextContentMd: string | undefined;
  let patch: Partial<MediaAsset> = { ...basePatch, archiveState: 'metadata_only' };
  let tempVideoPath: string | null = null;
  try {
    if (decision.action === 'archive' && !signal?.aborted) {
      const dl = await rt.downloadAndIngestVideo(
        asset.sourceUrl,
        `${input.taskId}-emb`,
        settings.safetyValves.qualityCap,
        ytDlpOpts,
        true,
        onProgress,
      );
      tempVideoPath = dl.tempPath;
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

    if (transcript.segments.length > 0) {
      const displayTitle = asset.title || meta.title;
      const marker = `<summary>视频笔记与字幕：${escapeSummaryTitle(displayTitle)}</summary>`;
      if (!doc.contentMd.includes(marker)) {
        const built = await buildVideoNoteContent(
          {
            taskId: input.taskId,
            title: displayTitle,
            mediaId: asset.id,
            durationSec: meta.durationSec,
            sourceUrl: asset.sourceUrl,
            transcript,
            noteStyle: settings.noteStyle,
            videoFilePath: tempVideoPath,
            llmConfig: rt.deps.settingsStore.getResolvedLlmConfig(true),
            signal,
            onProgress,
          },
          {
            casStore: rt.deps.casStore,
            ffmpegService: rt.deps.ffmpegService,
            createLlm: rt.createLlm,
            logger: rt.deps.logger,
            tempDir: rt.tempDir,
          },
        );
        const details = buildEmbeddedVideoDetailsBlock({
          title: displayTitle,
          ...(built.summaryMd ? { summaryMd: built.summaryMd } : {}),
          segments: transcript.segments,
        });
        nextContentMd = `${doc.contentMd.trimEnd()}\n\n${details}`;
      }
    }
  } finally {
    if (tempVideoPath) {
      await rm(tempVideoPath, { force: true }).catch(() => undefined);
    }
  }

  return updateAsset(patch, nextContentMd);
}

export async function runReleaseArchivedVideo(
  rt: RemoteVideoRuntime,
  input: { readonly docId: string; readonly mediaId: string },
): Promise<Result<LocalDocument, AppError>> {
  const doc = rt.deps.localStore.getDocument(input.docId);
  if (!doc) {
    return err(createAppError('NOT_FOUND', '文档不存在', { retryable: false }));
  }
  const targetIdx = doc.mediaManifest.findIndex((m) => m.id === input.mediaId);
  const asset = targetIdx >= 0 ? doc.mediaManifest[targetIdx] : undefined;
  if (!asset) {
    return err(createAppError('NOT_FOUND', '未找到对应的视频资源', { retryable: false }));
  }
  if (!isHttpUrl(asset.sourceUrl)) {
    return err(
      createAppError('INVALID_INPUT', '本地导入的视频无远程源链接，不支持释放原片', {
        retryable: false,
      }),
    );
  }
  const oldBlobHash = asset.blobHash;
  const nextManifest = doc.mediaManifest.map((m, i) =>
    i === targetIdx
      ? {
          ...m,
          blobHash: null,
          status: 'remote_only' as const,
          archiveState: 'metadata_only' as const,
        }
      : m,
  );
  const updated = rt.deps.localStore.updateDocument(doc.id, { mediaManifest: nextManifest });
  const result = await persistDocAndNotify(rt, updated);
  if (result.ok && oldBlobHash) {
    await reclaimUnreferencedBlobsNow({
      localStore: rt.deps.localStore,
      casStore: rt.deps.casStore,
      logger: rt.deps.logger,
      hashes: [oldBlobHash],
    });
  }
  return result;
}
