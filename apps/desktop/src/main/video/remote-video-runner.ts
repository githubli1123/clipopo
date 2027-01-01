import { releaseArchivedVideoFromDocument, type ReleaseVideoInput } from './release-video.js';
import { collectLeaseVideo } from './collect-lease-video.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppError, err, type AppError, type MediaAsset, type Result } from '@clipopo/shared';
import {
  exportClipSessionNetscapeCookies,
  getClipSessionCookieHeader,
} from '../clip/clip-cookies.js';
import type { LocalDocument } from '../db/types.js';
import { captureVideoViaBrowser } from './browser-video-capture.js';
import { runClipVideoUrl, type ClipVideoUrlInput } from './remote-video-clipper.js';
import {
  archiveRemotePoster,
  buildSourceKey,
  runEmbeddedVideoBackfill,
  type BackfillEmbeddedVideoInput,
  type RemoteVideoRuntime,
  type RemoteVideoRunnerDeps,
  type RemoteVideoRunOptions,
} from './remote-video-embedded.js';
import type { VideoTraceCallback } from './resolvers/registry.js';
import { attachLocalMediaToDocument, type AttachLocalMediaInput } from './video-attach-local.js';
import { runFullReparseVideoNote } from './video-full-reparse.js';
import { runRegenerateVideoNote, type RegenerateVideoNoteInput } from './video-note-regenerator.js';
import {
  resolveVideoTranscript,
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-transcript-resolver.js';
import { parseYtDlpProgressLine } from './ytdlp-progress.js';
import type { YtDlpRequestOptions } from './ytdlp-service.js';

export type {
  AttachLocalMediaInput,
  BackfillEmbeddedVideoInput,
  ClipVideoUrlInput,
  RegenerateVideoNoteInput,
  RemoteVideoRunnerDeps,
  RemoteVideoRunOptions,
};

export class RemoteVideoRunner {
  private readonly tempDir: string;
  private readonly getCookieHeader: (url: string) => Promise<string>;
  private readonly exportNetscapeCookies: (url: string) => Promise<string | null>;
  private readonly runtime: RemoteVideoRuntime;

  constructor(private readonly deps: RemoteVideoRunnerDeps) {
    this.tempDir = deps.tempDir ?? join(tmpdir(), 'clipopo-video-remote');
    this.getCookieHeader = deps.getCookieHeader ?? getClipSessionCookieHeader;
    this.exportNetscapeCookies = deps.exportNetscapeCookies ?? exportClipSessionNetscapeCookies;
    const captureViaBrowser =
      deps.captureViaBrowser ??
      ((params) => captureVideoViaBrowser(params, { logger: deps.logger }));
    this.runtime = {
      deps: { ...deps, captureViaBrowser },
      tempDir: this.tempDir,
      getCookieHeader: this.getCookieHeader,
      buildYtDlpOpts: (url, refererUrl, signal, onProgress) =>
        this.buildYtDlpOpts(url, refererUrl, signal, onProgress),
      archivePoster: (thumb, referer) =>
        archiveRemotePoster(deps.imageFetcher, deps.casStore, thumb, referer),
      downloadAndIngestVideo: (url, prefix, qualityCap, opts, onProgress) =>
        this.downloadAndIngestVideo(url, prefix, qualityCap, opts, onProgress),
      resolveTranscriptForUrl: (params) => this.resolveTranscriptForUrl(params),
    };
  }

  private async buildYtDlpOpts(
    url: string,
    refererUrl?: string,
    signal?: AbortSignal,
    onProgress?: VideoProgressCallback,
  ): Promise<YtDlpRequestOptions> {
    const netscapeCookies = await this.exportNetscapeCookies(url);
    const proxyUrl = this.deps.settingsStore.getProxyUrl();
    return {
      ...(refererUrl ? { refererUrl } : {}),
      ...(netscapeCookies ? { netscapeCookies } : {}),
      ...(proxyUrl ? { proxyUrl } : {}),
      ...(signal ? { signal } : {}),
      ...(onProgress
        ? {
            onProgressLine: (() => {
              let lastEmitMs = 0;
              return (line: string) => {
                const label = parseYtDlpProgressLine(line);
                if (!label) return;
                const now = Date.now();
                if (lastEmitMs === 0 || label.includes('100%') || now - lastEmitMs >= 250) {
                  lastEmitMs = now;
                  onProgress('downloading', label);
                }
              };
            })(),
          }
        : {}),
    };
  }

  private async downloadAndIngestVideo(
    url: string,
    filePrefix: string,
    qualityCap: '720p' | '1080p' | 'best',
    ytDlpOpts: YtDlpRequestOptions,
    onProgress?: VideoProgressCallback,
  ): Promise<{
    readonly error?: AppError;
    readonly tempPath: string | null;
    readonly blobHash: string | null;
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
      return { tempPath: null, blobHash: null, error: dlRes.error };
    }
    onProgress?.('archiving', '正在流式归档视频至本地 CAS...');
    const ingested = await this.deps.casStore.ingest({
      kind: 'file_path',
      path: dlRes.value,
      mimeType: 'video/mp4',
    });
    return ingested.ok
      ? { tempPath: dlRes.value, blobHash: ingested.value.hash }
      : { tempPath: dlRes.value, blobHash: null, error: ingested.error };
  }

  private resolveTranscriptForUrl(params: {
    readonly taskId: string;
    readonly url: string;
    readonly platform: string;
    readonly videoId?: string;
    readonly ytDlpOpts: YtDlpRequestOptions;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: VideoTraceCallback;
  }): Promise<ResolvedTranscript> {
    return resolveVideoTranscript(
      {
        taskId: params.taskId,
        url: params.url,
        sourceKey: buildSourceKey(params.url, params.platform, params.videoId),
        isBilibili: params.platform === 'bilibili',
        ytDlpOpts: params.ytDlpOpts,
        signal: params.signal,
        onProgress: params.onProgress,
        onTrace: params.onTrace,
      },
      {
        ytDlp: this.deps.ytDlp,
        transcriptCache: this.deps.transcriptCache,
        getCookieHeader: this.getCookieHeader,
        logger: this.deps.logger,
        tempDir: this.tempDir,
      },
    );
  }

  clipVideoUrl(
    input: ClipVideoUrlInput,
    runOptions?: RemoteVideoRunOptions,
  ): Promise<Result<LocalDocument, AppError>> {
    return runClipVideoUrl(this.runtime, input, runOptions);
  }

  collectForLease(
    taskId: string,
    url: string,
    signal: AbortSignal,
    longConfirmed: boolean,
    post?: MediaAsset,
  ) {
    return collectLeaseVideo(this.runtime, taskId, url, signal, longConfirmed, post);
  }

  backfillEmbeddedVideo(
    input: BackfillEmbeddedVideoInput,
    runOptions?: RemoteVideoRunOptions,
  ): Promise<Result<LocalDocument, AppError>> {
    return runEmbeddedVideoBackfill(this.runtime, input, runOptions);
  }

  releaseArchivedVideo(input: ReleaseVideoInput): Promise<Result<LocalDocument, AppError>> {
    return releaseArchivedVideoFromDocument(this.deps, input);
  }

  regenerateVideoNote(
    input: RegenerateVideoNoteInput,
    runOptions?: RemoteVideoRunOptions,
  ): Promise<Result<LocalDocument, AppError>> {
    if (
      input.targetMode === 'overwrite' &&
      input.expectedVersion !== undefined &&
      this.deps.localStore.getDocument(input.docId)?.baseVersion !== input.expectedVersion
    )
      return Promise.resolve(
        err(createAppError('CONFLICT', '排队期间笔记已变化，请重新确认后再解析')),
      );
    if (input.reparseMode === 'full_reparse') {
      return runFullReparseVideoNote(this.runtime, input, runOptions);
    }
    return runRegenerateVideoNote(this.runtime, input, runOptions);
  }

  attachLocalMedia(input: AttachLocalMediaInput): Promise<Result<LocalDocument, AppError>> {
    return attachLocalMediaToDocument(
      {
        localStore: this.deps.localStore,
        casStore: this.deps.casStore,
        documents: this.deps.documents,
        ffmpegService: this.deps.ffmpegService,
        logger: this.deps.logger,
        tempDir: this.tempDir,
      },
      input,
    );
  }
}
