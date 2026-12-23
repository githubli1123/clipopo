import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type { ImageFetcher } from '../clip/clip-session.js';
import type { LocalStore } from '../db/local-store.js';
import type { SecretCodec } from '../db/secret-codec.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import { FfmpegService } from './ffmpeg-service.js';
import { LocalVideoImporter } from './local-video-importer.js';
import { RemoteVideoRunner } from './remote-video-runner.js';
import { ToolchainResolver } from './toolchain-resolver.js';
import { VideoJobQueue, type VideoJobFinishedEvent } from './video-job-queue.js';
import { createKvVideoJobStore } from './video-job-store.js';
import { VideoSettingsStore } from './video-settings-store.js';
import { cleanupStaleVideoTempDir } from './video-temp-cleanup.js';
import { VideoTranscriptCache } from './video-transcript-cache.js';
import { YtDlpService } from './ytdlp-service.js';
import type { ExternalToolName } from '@clipopo/shared';
import type { VideoQueueUpdateEvent } from '../../shared/ipc.js';

export interface VideoSubsystemDeps {
  readonly userDataDir: string;
  readonly resourcesPath: string;
  readonly toolOverrides: Partial<Record<ExternalToolName, string>>;
  readonly localStore: LocalStore;
  readonly secretCodec: SecretCodec;
  readonly casStore: CasBlobStore;
  readonly mdMirror: MdMirrorService;
  readonly imageFetcher: ImageFetcher;
  readonly logger: LoggerPort;
  readonly onDocumentChanged: () => void;
  readonly onQueueUpdate: (event: VideoQueueUpdateEvent) => void;
  readonly onJobFinished?: (event: VideoJobFinishedEvent) => void;
}

export interface VideoSubsystem {
  readonly videoSettingsStore: VideoSettingsStore;
  readonly toolchainResolver: ToolchainResolver;
  readonly remoteVideoRunner: RemoteVideoRunner;
  readonly videoQueue: VideoJobQueue;
  readonly transcriptCache: VideoTranscriptCache;
}

export function createVideoSubsystem(deps: VideoSubsystemDeps): VideoSubsystem {
  const videoSettingsStore = new VideoSettingsStore(deps.localStore, deps.secretCodec);
  const toolchainResolver = new ToolchainResolver({
    userDataBinDir: join(deps.userDataDir, 'bin'),
    bundledBinDir: join(deps.resourcesPath, 'bin', `${process.platform}-${process.arch}`),
    envOverrides: deps.toolOverrides,
    getUserOverrides: () => videoSettingsStore.getToolOverrides(),
  });
  const ffmpegService = new FfmpegService({
    toolchain: toolchainResolver,
    logger: deps.logger,
  });
  const tmpVideoDir = join(deps.userDataDir, 'tmp-video');
  void cleanupStaleVideoTempDir(tmpVideoDir, deps.logger);
  const ytDlp = new YtDlpService({
    toolchain: toolchainResolver,
    logger: deps.logger,
    tempDir: tmpVideoDir,
  });
  const transcriptCache = new VideoTranscriptCache(deps.localStore.getDatabase());
  const localVideoImporter = new LocalVideoImporter({
    localStore: deps.localStore,
    casStore: deps.casStore,
    mdMirror: deps.mdMirror,
    ffmpegService,
    logger: deps.logger,
    tempDir: tmpVideoDir,
    transcriptCache,
    settingsStore: videoSettingsStore,
    onDocumentChanged: deps.onDocumentChanged,
  });
  const remoteVideoRunner = new RemoteVideoRunner({
    localStore: deps.localStore,
    casStore: deps.casStore,
    mdMirror: deps.mdMirror,
    ytDlp,
    ffmpegService,
    toolchain: toolchainResolver,
    imageFetcher: deps.imageFetcher,
    transcriptCache,
    settingsStore: videoSettingsStore,
    logger: deps.logger,
    tempDir: tmpVideoDir,
    onDocumentChanged: deps.onDocumentChanged,
  });
  const videoQueue = new VideoJobQueue({
    localImporter: localVideoImporter,
    remoteRunner: remoteVideoRunner,
    persistence: createKvVideoJobStore(deps.localStore),
    logger: deps.logger,
    onUpdate: deps.onQueueUpdate,
    onJobFinished: deps.onJobFinished,
  });

  return {
    videoSettingsStore,
    toolchainResolver,
    remoteVideoRunner,
    videoQueue,
    transcriptCache,
  };
}
