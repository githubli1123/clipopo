import { VideoAnalysis } from './video-analysis.js';
import { dialog } from 'electron';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type { ImageFetcher } from '../clip/clip-session.js';
import type { LocalStore } from '../db/local-store.js';
import type { DocumentWriter } from '../document-mutations.js';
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

export interface VideoSubsystemDeps extends Pick<
  ConstructorParameters<typeof VideoAnalysis>[0],
  'client' | 'cloudClient' | 'cloudBlobResolver' | 'clipQueue'
> {
  readonly userDataDir: string;
  readonly resourcesPath: string;
  readonly toolOverrides: Partial<Record<ExternalToolName, string>>;
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly documents: DocumentWriter;
  readonly imageFetcher: ImageFetcher;
  readonly logger: LoggerPort;
  readonly onQueueUpdate: (event: VideoQueueUpdateEvent) => void;
  readonly onJobFinished?: (event: VideoJobFinishedEvent) => void;
}

export interface VideoSubsystem {
  readonly videoAnalysis: VideoAnalysis;
  readonly videoSettingsStore: VideoSettingsStore;
  readonly toolchainResolver: ToolchainResolver;
  readonly remoteVideoRunner: RemoteVideoRunner;
  readonly videoQueue: VideoJobQueue;
  readonly transcriptCache: VideoTranscriptCache;
}

export function createVideoSubsystem(deps: VideoSubsystemDeps): VideoSubsystem {
  const videoSettingsStore = new VideoSettingsStore(deps.localStore);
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
  const transcriptCache = new VideoTranscriptCache(deps.localStore);
  const localVideoImporter = new LocalVideoImporter({
    localStore: deps.localStore,
    casStore: deps.casStore,
    documents: deps.documents,
    ffmpegService,
    logger: deps.logger,
    tempDir: tmpVideoDir,
    transcriptCache,
  });
  const remoteVideoRunner = new RemoteVideoRunner({
    localStore: deps.localStore,
    casStore: deps.casStore,
    documents: deps.documents,
    ytDlp,
    ffmpegService,
    toolchain: toolchainResolver,
    imageFetcher: deps.imageFetcher,
    transcriptCache,
    settingsStore: videoSettingsStore,
    logger: deps.logger,
    tempDir: tmpVideoDir,
  });
  const videoQueue = new VideoJobQueue({
    localImporter: localVideoImporter,
    async confirmDuration(title, seconds) {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        message: '视频超过 120 分钟，继续处理吗？',
        detail:
          title +
          ' · 约 ' +
          String(Math.ceil(seconds / 60)) +
          ' 分钟。处理可能需要较多时间和存储空间。仍按当前下载限制处理，不会自动扣分。',
        buttons: ['取消', '继续处理'],
        defaultId: 0,
        cancelId: 0,
      });
      return response === 1;
    },
    remoteRunner: remoteVideoRunner,
    persistence: createKvVideoJobStore(deps.localStore),
    logger: deps.logger,
    onUpdate: deps.onQueueUpdate,
    onJobFinished: deps.onJobFinished,
  });

  return {
    videoAnalysis: new VideoAnalysis({ ...deps, ffmpegService, tempDir: tmpVideoDir }),
    videoSettingsStore,
    toolchainResolver,
    remoteVideoRunner,
    videoQueue,
    transcriptCache,
  };
}
