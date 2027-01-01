import type { VideoAnalysis } from './video/video-analysis.js';
import { buildSystemHealth, type ClockPort, type LoggerPort } from '@clipopo/core';
import {
  ClientErrorReportSchema,
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  type Ack,
} from '../shared/ipc.js';
import type { ClipQueueService } from './clip/clip-queue-service.js';
import type { LocalStore } from './db/local-store.js';
import type { DocumentMutations } from './document-mutations.js';
import type { DiagnosticsSubsystem } from './diagnostics/diagnostics-subsystem.js';
import { registerBrowserHandlers } from './ipc-browser.js';
import { registerDiagnosticsHandlers } from './ipc-diagnostics.js';
import { registerDocAndClipHandlers } from './ipc-docs.js';
import { registerAuthSyncAndSettingsHandlers } from './ipc-sync.js';
import { registerTransferHandlers } from './ipc-transfer.js';
import { registerUpdaterHandlers } from './ipc-updater.js';
import { registerVideoHandlers } from './ipc-video.js';
import type { UpdateService } from './updater/update-service.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { MdMirrorService } from './mirror/md-mirror.js';
import type { AuthProfileStore } from './storage/auth-profile-store.js';
import type { CasBlobStore } from './storage/cas-blob-store.js';
import type { CloudApiClient } from './sync/cloud-client.js';
import type { SyncEngine } from './sync/sync-engine.js';
import type { RemoteVideoRunner } from './video/remote-video-runner.js';
import type { ToolchainResolver } from './video/toolchain-resolver.js';
import type { VideoJobQueue } from './video/video-job-queue.js';
import type { VideoSettingsStore } from './video/video-settings-store.js';
import type { VideoTranscriptCache } from './video/video-transcript-cache.js';

const systemClock: ClockPort = {
  nowIso: () => new Date().toISOString(),
  nowMs: () => Date.now(),
};

export interface DesktopIpcServices {
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly mdMirror: MdMirrorService;
  readonly documents: DocumentMutations;
  readonly clipQueue: ClipQueueService;
  readonly videoAnalysis: VideoAnalysis;
  readonly videoQueue: VideoJobQueue;
  readonly remoteVideoRunner: RemoteVideoRunner;
  readonly videoSettingsStore: VideoSettingsStore;
  readonly toolchainResolver: ToolchainResolver;
  readonly transcriptCache?: Pick<VideoTranscriptCache, 'getStats' | 'clearAll'>;
  readonly cloudClient: CloudApiClient;
  readonly syncEngine: SyncEngine;
  readonly authProfileStore: AuthProfileStore;
  readonly defaultServerUrl: string;
  readonly instanceName: string | null;
  readonly diagnostics?: DiagnosticsSubsystem;
  readonly updater?: UpdateService;
}

export function registerIpcHandlers(logger: LoggerPort, services: DesktopIpcServices): void {
  registerSafeIpcHandler({
    channel: IPC_CHANNELS.SYSTEM_HEALTH,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => buildSystemHealth('desktop', systemClock),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.LOG_CLIENT_ERROR,
    logger,
    inputSchema: ClientErrorReportSchema,
    handler: ({ input, logger: reqLogger }): Ack => {
      reqLogger.error('renderer error reported', {
        source: input.source,
        errorMessage: input.message,
        stack: input.stack,
        componentStack: input.componentStack,
      });
      return { accepted: true };
    },
  });

  registerDocAndClipHandlers({
    logger,
    localStore: services.localStore,
    casStore: services.casStore,
    documents: services.documents,
    clipQueue: services.clipQueue,
  });

  registerAuthSyncAndSettingsHandlers({
    logger,
    localStore: services.localStore,
    casStore: services.casStore,
    mdMirror: services.mdMirror,
    cloudClient: services.cloudClient,
    syncEngine: services.syncEngine,
    authProfileStore: services.authProfileStore,
    defaultServerUrl: services.defaultServerUrl,
    instanceName: services.instanceName,
  });

  registerTransferHandlers({
    logger,
    localStore: services.localStore,
    casStore: services.casStore,
    documents: services.documents,
  });

  registerVideoHandlers({
    logger,
    localStore: services.localStore,
    videoAnalysis: services.videoAnalysis,
    videoQueue: services.videoQueue,
    remoteVideoRunner: services.remoteVideoRunner,
    videoSettingsStore: services.videoSettingsStore,
    toolchainResolver: services.toolchainResolver,
    transcriptCache: services.transcriptCache,
  });

  registerBrowserHandlers({ logger });
  if (services.diagnostics) {
    registerDiagnosticsHandlers({ logger, diagnostics: services.diagnostics });
  }
  if (services.updater) {
    registerUpdaterHandlers({ logger, updater: services.updater });
  }
}
