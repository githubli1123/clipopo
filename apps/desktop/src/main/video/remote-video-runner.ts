import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AsrPort, LlmPort } from '@clipopo/core';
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
import {
  exportClipSessionNetscapeCookies,
  getClipSessionCookieHeader,
} from '../clip/clip-session.js';
import type { LocalDocument } from '../db/types.js';
import { createAsrAdapter } from './asr-factory.js';
import {
  OpenAiCompatibleLlmAdapter,
  type OpenAiAsrConfig,
  type OpenAiLlmConfig,
} from './openai-providers.js';
import {
  archiveRemotePoster,
  buildSourceKey,
  isHttpUrl,
  runEmbeddedVideoBackfill,
  runReleaseArchivedVideo,
  type BackfillEmbeddedVideoInput,
  type RemoteVideoRunnerDeps,
  type RemoteVideoRunOptions,
  type RemoteVideoRuntime,
} from './remote-video-embedded.js';
import { runRegenerateVideoNote, type RegenerateVideoNoteInput } from './video-note-regenerator.js';
import {
  buildVideoNoteContent,
  resolveVideoTranscript,
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-transcript-resolver.js';
import type { YtDlpRequestOptions } from './ytdlp-service.js';

export type {
  BackfillEmbeddedVideoInput,
  RegenerateVideoNoteInput,
  RemoteVideoRunnerDeps,
  RemoteVideoRunOptions,
};

export interface ClipVideoUrlInput {
  readonly taskId: string;
  readonly url: string;
  readonly syncPolicy?: SyncPolicy;
  readonly forceArchive?: boolean;
}

export class RemoteVideoRunner {
  private readonly tempDir: string;
  private readonly getCookieHeader: (url: string) => Promise<string>;
  private readonly exportNetscapeCookies: (url: string) => Promise<string | null>;
  private readonly createLlm: (config: OpenAiLlmConfig) => LlmPort;
  private readonly createAsr: (config: OpenAiAsrConfig) => AsrPort;
  private readonly runtime: RemoteVideoRuntime;

  constructor(private readonly deps: RemoteVideoRunnerDeps) {
    this.tempDir = deps.tempDir ?? join(tmpdir(), 'clipopo-video-remote');
    this.getCookieHeader = deps.getCookieHeader ?? getClipSessionCookieHeader;
    this.exportNetscapeCookies = deps.exportNetscapeCookies ?? exportClipSessionNetscapeCookies;
    this.createLlm =
      deps.createLlm ?? ((cfg) => new OpenAiCompatibleLlmAdapter(cfg, undefined, deps.logger));
    this.createAsr = deps.createAsr ?? ((cfg) => createAsrAdapter(cfg));
    this.runtime = {
      deps,
      tempDir: this.tempDir,
      getCookieHeader: this.getCookieHeader,
      createLlm: this.createLlm,
      createAsr: this.createAsr,
      buildYtDlpOpts: (url, refererUrl, signal) => this.buildYtDlpOpts(url, refererUrl, signal),
      archivePoster: (thumb, referer) =>
        archiveRemotePoster(deps.imageFetcher, deps.casStore, thumb, referer),
      downloadAndIngestVideo: (url, prefix, qualityCap, opts, shouldIngest, onProgress) =>
        this.downloadAndIngestVideo(url, prefix, qualityCap, opts, shouldIngest, onProgress),
      resolveTranscriptForUrl: (params) => this.resolveTranscriptForUrl(params),
    };
  }

  private async buildYtDlpOpts(
    url: string,
    refererUrl?: string,
    signal?: AbortSignal,
  ): Promise<YtDlpRequestOptions> {
    const netscapeCookies = await this.exportNetscapeCookies(url);
    const proxyUrl = this.deps.settingsStore.getProxyUrl();
    return {
      ...(refererUrl ? { refererUrl } : {}),
      ...(netscapeCookies ? { netscapeCookies } : {}),
      ...(proxyUrl ? { proxyUrl } : {}),
      ...(signal ? { signal } : {}),
    };
  }

  private async downloadAndIngestVideo(
    url: string,
    filePrefix: string,
    qualityCap: '720p' | '1080p' | 'best',
    ytDlpOpts: YtDlpRequestOptions,
    shouldIngest: boolean,
    onProgress?: VideoProgressCallback,
  ): Promise<{
    readonly tempPath: string | null;
    readonly blobHash: string | null;
    readonly failed: boolean;
  }> {
    onProgress?.('downloading', '正在下载视频流...');
    const dlRes = await this.deps.ytDlp.downloadVideo(
      url,
      this.tempDir,
      filePrefix,
      qualityCap,
      ytDlpOpts,
    );
    if (!dlRes.ok) {
      this.deps.logger.warn('video download failed', {
        filePrefix,
        code: dlRes.error.code,
        message: dlRes.error.message,
      });
      return { tempPath: null, blobHash: null, failed: true };
    }
    if (!shouldIngest) {
      return { tempPath: dlRes.value, blobHash: null, failed: false };
    }
    onProgress?.('archiving', '正在流式归档视频至本地 CAS...');
    const ingested = await this.deps.casStore.ingest({
      kind: 'file_path',
      path: dlRes.value,
      mimeType: 'video/mp4',
    });
    return ingested.ok
      ? { tempPath: dlRes.value, blobHash: ingested.value.hash, failed: false }
      : { tempPath: dlRes.value, blobHash: null, failed: true };
  }

  private resolveTranscriptForUrl(params: {
    readonly taskId: string;
    readonly url: string;
    readonly platform: string;
    readonly videoId?: string;
    readonly durationSec?: number;
    readonly allowAsr: boolean;
    readonly ytDlpOpts: YtDlpRequestOptions;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
  }): Promise<ResolvedTranscript> {
    return resolveVideoTranscript(
      {
        taskId: params.taskId,
        url: params.url,
        sourceKey: buildSourceKey(params.url, params.platform, params.videoId),
        isBilibili: params.platform === 'bilibili',
        allowAsr: params.allowAsr,
        asrConfig: this.deps.settingsStore.getResolvedAsrConfig(true),
        ...(params.durationSec !== undefined ? { durationSec: params.durationSec } : {}),
        ytDlpOpts: params.ytDlpOpts,
        signal: params.signal,
        onProgress: params.onProgress,
      },
      {
        ytDlp: this.deps.ytDlp,
        ffmpegService: this.deps.ffmpegService,
        transcriptCache: this.deps.transcriptCache,
        getCookieHeader: this.getCookieHeader,
        createAsr: this.createAsr,
        logger: this.deps.logger,
        tempDir: this.tempDir,
      },
    );
  }

  async clipVideoUrl(
    input: ClipVideoUrlInput,
    runOptions?: RemoteVideoRunOptions,
  ): Promise<Result<LocalDocument, AppError>> {
    const url = input.url.trim();
    if (!isHttpUrl(url)) {
      return err(
        createAppError('INVALID_INPUT', '仅支持 http/https 视频链接', { retryable: false }),
      );
    }
    const { signal, onProgress } = runOptions ?? {};
    const route = classifyClipUrl(url);
    const platform = route.kind === 'video' ? route.platform : 'generic';
    const videoId = route.kind === 'video' ? route.videoId : undefined;
    const settings = this.deps.settingsStore.getSettings();
    const llmConfig = this.deps.settingsStore.getResolvedLlmConfig(true);
    const ytDlpOpts = await this.buildYtDlpOpts(url, undefined, signal);

    onProgress?.('probing', '正在探测视频元数据...');
    const metaRes = await this.deps.ytDlp.dumpMetadata(url, ytDlpOpts);
    if (!metaRes.ok) return metaRes;
    const meta = metaRes.value;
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

    const posterBlobHash = await this.runtime.archivePoster(meta.thumbnailUrl, url);
    const transcript = await this.resolveTranscriptForUrl({
      taskId: input.taskId,
      url,
      platform,
      videoId,
      durationSec: meta.durationSec,
      allowAsr: settings.preset !== 'lightweight' || Boolean(input.forceArchive),
      ytDlpOpts,
      signal,
      onProgress,
    });

    const shouldDownloadVideo =
      decision.action === 'archive' ||
      (decision.action === 'download_and_discard' &&
        Boolean(llmConfig) &&
        transcript.segments.length > 0);

    let tempVideoPath: string | null = null;
    let videoBlobHash: string | null = null;
    let archiveState: MediaAsset['archiveState'] =
      decision.action === 'needs_confirm' ? 'needs_confirm' : 'metadata_only';
    let contentMd: string;
    const extraAssetHashes: string[] = [];

    try {
      if (shouldDownloadVideo && !signal?.aborted) {
        const dl = await this.downloadAndIngestVideo(
          url,
          `${input.taskId}-video`,
          settings.safetyValves.qualityCap,
          ytDlpOpts,
          decision.action === 'archive',
          onProgress,
        );
        tempVideoPath = dl.tempPath;
        if (decision.action === 'archive') {
          videoBlobHash = dl.blobHash;
          archiveState = dl.blobHash ? 'archived' : 'failed';
          if (dl.blobHash && transcript.segments.length > 0 && transcript.source !== 'none') {
            this.deps.transcriptCache.set({
              sourceKey: `media:${dl.blobHash}`,
              sourceType: transcript.source,
              language: transcript.language,
              segments: transcript.segments,
            });
          }
        }
      }

      const built = await buildVideoNoteContent(
        {
          taskId: input.taskId,
          title: meta.title,
          mediaId: 'v1',
          durationSec: meta.durationSec,
          sourceUrl: meta.webpageUrl ?? url,
          transcript,
          noteStyle: settings.noteStyle,
          videoFilePath: tempVideoPath,
          llmConfig,
          signal,
          onProgress,
        },
        {
          casStore: this.deps.casStore,
          ffmpegService: this.deps.ffmpegService,
          createLlm: this.createLlm,
          logger: this.deps.logger,
          tempDir: this.tempDir,
        },
      );
      contentMd = built.contentMd;
      extraAssetHashes.push(...built.extraAssetHashes);
    } finally {
      if (tempVideoPath) {
        await rm(tempVideoPath, { force: true }).catch(() => undefined);
      }
    }

    const asset: MediaAsset = {
      id: 'v1',
      kind: 'video',
      provider: platform,
      sourceUrl: meta.webpageUrl ?? url,
      title: meta.title,
      mimeType: 'video/mp4',
      ...(meta.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
      ...(meta.width !== undefined ? { width: meta.width } : {}),
      ...(meta.height !== undefined ? { height: meta.height } : {}),
      ...(meta.thumbnailUrl ? { posterUrl: meta.thumbnailUrl } : {}),
      role: 'content',
      archiveState,
      blobHash: videoBlobHash,
      posterBlobHash,
      status: videoBlobHash ? 'local' : 'remote_only',
    };

    const assetHashes = [
      ...new Set([
        ...(videoBlobHash ? [videoBlobHash] : []),
        ...(posterBlobHash ? [posterBlobHash] : []),
        ...extraAssetHashes,
      ]),
    ];
    const requestedPolicy: SyncPolicy = input.syncPolicy ?? 'inherit';
    const effective = resolveEffectiveSyncPolicy(
      requestedPolicy,
      this.deps.localStore.getDefaultSyncPolicy(),
    );

    const doc = this.deps.localStore.createDocument({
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

    await this.deps.mdMirror.syncDocument(doc);
    if (effective === 'cloud_sync') {
      this.deps.onDocumentChanged?.();
    }
    return ok(doc);
  }

  backfillEmbeddedVideo(
    input: BackfillEmbeddedVideoInput,
    runOptions?: RemoteVideoRunOptions,
  ): Promise<Result<LocalDocument, AppError>> {
    return runEmbeddedVideoBackfill(this.runtime, input, runOptions);
  }

  releaseArchivedVideo(input: {
    readonly docId: string;
    readonly mediaId: string;
  }): Promise<Result<LocalDocument, AppError>> {
    return runReleaseArchivedVideo(this.runtime, input);
  }

  regenerateVideoNote(
    input: RegenerateVideoNoteInput,
    runOptions?: RemoteVideoRunOptions,
  ): Promise<Result<LocalDocument, AppError>> {
    return runRegenerateVideoNote(this.runtime, input, runOptions);
  }
}
