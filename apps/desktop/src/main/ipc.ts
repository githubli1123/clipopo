import { buildSystemHealth, type ClockPort, type LoggerPort } from '@clipopo/core';
import {
  ClientErrorReportSchema,
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  type Ack,
} from '../shared/ipc.js';
import type { ClipService } from './clip/clip-service.js';
import type { LocalStore } from './db/local-store.js';
import { registerDocAndClipHandlers } from './ipc-docs.js';
import { registerAuthSyncAndSettingsHandlers } from './ipc-sync.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { MdMirrorService } from './mirror/md-mirror.js';
import type { CasBlobStore } from './storage/cas-blob-store.js';
import type { CloudApiClient } from './sync/cloud-client.js';
import type { SyncEngine } from './sync/sync-engine.js';

const systemClock: ClockPort = {
  nowIso: () => new Date().toISOString(),
  nowMs: () => Date.now(),
};

export interface DesktopIpcServices {
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly mdMirror: MdMirrorService;
  readonly clipService: ClipService;
  readonly cloudClient: CloudApiClient;
  readonly syncEngine: SyncEngine;
  readonly defaultServerUrl: string;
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
    mdMirror: services.mdMirror,
    clipService: services.clipService,
    syncEngine: services.syncEngine,
  });

  registerAuthSyncAndSettingsHandlers({
    logger,
    localStore: services.localStore,
    casStore: services.casStore,
    mdMirror: services.mdMirror,
    cloudClient: services.cloudClient,
    syncEngine: services.syncEngine,
    defaultServerUrl: services.defaultServerUrl,
  });
}
