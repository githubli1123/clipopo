import type { AsrPort, LlmPort, LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import type { AppError, Result } from '@clipopo/shared';
import type { VideoJobStage } from '../../shared/ipc.js';
import type { ImageFetcher } from '../clip/clip-session.js';
import type { LocalStore } from '../db/local-store.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { BrowserCapturedVideo } from './browser-video-capture.js';
import type { FfmpegService } from './ffmpeg-service.js';
import type { OpenAiAsrConfig, OpenAiLlmConfig } from './openai-providers.js';
import type { VideoSettingsStore } from './video-settings-store.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import type { ResolvedTranscript, VideoProgressCallback } from './video-transcript-resolver.js';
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
  > &
    Partial<Pick<FfmpegService, 'extractCoverFrame'>>;
  readonly toolchain?: ToolchainResolverPort;
  readonly captureViaBrowser?: (params: {
    readonly url: string;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
  }) => Promise<Result<BrowserCapturedVideo, AppError>>;
  readonly imageFetcher: Pick<ImageFetcher, 'fetchImage'>;
  readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'> &
    Partial<Pick<VideoTranscriptCache, 'remove'>>;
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
