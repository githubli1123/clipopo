import type { LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import type { AppError } from '@clipopo/shared';
import type { VideoJobStage } from '../../shared/ipc.js';
import type { ImageFetcher } from '../clip/clip-session.js';
import type { LocalStore } from '../db/local-store.js';
import type { DocumentWriter } from '../document-mutations.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { captureVideoViaBrowser } from './browser-video-capture.js';
import type { FfmpegService } from './ffmpeg-service.js';
import type { VideoSettingsStore } from './video-settings-store.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import type { ResolvedTranscript, VideoProgressCallback } from './video-transcript-resolver.js';
import type { YtDlpRequestOptions, YtDlpService } from './ytdlp-service.js';

export interface RemoteVideoRunnerDeps {
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly documents: DocumentWriter;
  readonly ytDlp: Pick<YtDlpService, 'dumpMetadata' | 'downloadSubtitles' | 'downloadVideo'>;
  readonly ffmpegService: Pick<
    FfmpegService,
    'extractKeyframeAt' | 'extractEmbeddedSubtitle' | 'probeMedia'
  > &
    Partial<Pick<FfmpegService, 'extractCoverFrame'>>;
  readonly toolchain?: ToolchainResolverPort;
  readonly captureViaBrowser?: (
    params: Parameters<typeof captureVideoViaBrowser>[0],
  ) => ReturnType<typeof captureVideoViaBrowser>;
  readonly imageFetcher: Pick<ImageFetcher, 'fetchImage'>;
  readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'> &
    Partial<Pick<VideoTranscriptCache, 'remove'>>;
  readonly settingsStore: Pick<VideoSettingsStore, 'getSettings' | 'getProxyUrl'>;
  readonly logger: LoggerPort;
  readonly tempDir?: string;
  readonly getCookieHeader?: (url: string) => Promise<string>;
  readonly exportNetscapeCookies?: (url: string) => Promise<string | null>;
}

export interface RemoteVideoRuntime {
  readonly deps: RemoteVideoRunnerDeps;
  readonly tempDir: string;
  readonly getCookieHeader: (url: string) => Promise<string>;
  readonly buildYtDlpOpts: (
    url: string,
    refererUrl?: string,
    signal?: AbortSignal,
    onProgress?: VideoProgressCallback,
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
    onProgress?: VideoProgressCallback,
  ) => Promise<{
    readonly error?: AppError;
    readonly tempPath: string | null;
    readonly blobHash: string | null;
  }>;
  readonly resolveTranscriptForUrl: (params: {
    readonly taskId: string;
    readonly url: string;
    readonly platform: string;
    readonly videoId?: string;
    readonly ytDlpOpts: YtDlpRequestOptions;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: RemoteVideoRunOptions['onTrace'];
  }) => Promise<ResolvedTranscript>;
}

export interface BackfillEmbeddedVideoInput {
  readonly taskId: string;
  readonly docId: string;
  readonly mediaId: string;
  readonly forceArchive?: boolean;
}

export interface RemoteVideoRunOptions {
  readonly confirmDuration?: (seconds: number) => Promise<boolean>;
  readonly signal?: AbortSignal;
  readonly onProgress?: VideoProgressCallback;
  readonly onTrace?: (stage: VideoJobStage, method: string, detail: string) => void;
}
