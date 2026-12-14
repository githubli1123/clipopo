import type { LoggerPort } from '@clipopo/core';
import { toAppException, type DevicePlatform } from '@clipopo/shared';
import { dialog } from 'electron';
import {
  AuthLoginInputSchema,
  AuthRegisterInputSchema,
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  SettingsSetDefaultPolicyInputSchema,
  SettingsSetMirrorConfigInputSchema,
  type Ack,
  type DesktopAuthState,
  type DesktopSettingsDto,
} from '../shared/ipc.js';
import type { LocalStore } from './db/local-store.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { MdMirrorService } from './mirror/md-mirror.js';
import { runLocalBlobGc } from './storage/blob-gc.js';
import type { CasBlobStore } from './storage/cas-blob-store.js';
import type { CloudApiClient } from './sync/cloud-client.js';
import type { SyncEngine } from './sync/sync-engine.js';

function currentDevicePlatform(): DevicePlatform {
  if (process.platform === 'darwin') {
    return 'desktop_mac';
  }
  if (process.platform === 'linux') {
    return 'desktop_linux';
  }
  return 'desktop_win';
}

function buildAuthState(localStore: LocalStore, defaultServerUrl: string): DesktopAuthState {
  const session = localStore.getAuthSession();
  if (!session) {
    return {
      authenticated: false,
      serverUrl: defaultServerUrl,
      user: null,
      device: null,
    };
  }
  return {
    authenticated: true,
    serverUrl: session.serverUrl,
    user: session.user,
    device: session.device,
  };
}

function buildSettingsDto(localStore: LocalStore, defaultServerUrl: string): DesktopSettingsDto {
  const mirror = localStore.getMirrorConfig();
  const session = localStore.getAuthSession();
  return {
    defaultSyncPolicy: localStore.getDefaultSyncPolicy(),
    mirrorEnabled: mirror.enabled,
    mirrorTargetDir: mirror.targetDir,
    serverUrl: session?.serverUrl ?? defaultServerUrl,
  };
}

export function registerAuthSyncAndSettingsHandlers(deps: {
  readonly logger: LoggerPort;
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly mdMirror: MdMirrorService;
  readonly cloudClient: CloudApiClient;
  readonly syncEngine: SyncEngine;
  readonly defaultServerUrl: string;
}): void {
  const { logger, localStore, casStore, mdMirror, cloudClient, syncEngine, defaultServerUrl } =
    deps;

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.AUTH_GET_SESSION,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => buildAuthState(localStore, defaultServerUrl),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.AUTH_REGISTER,
    logger,
    inputSchema: AuthRegisterInputSchema,
    handler: async ({ input }) => {
      const serverUrl = input.serverUrl ?? defaultServerUrl;
      const res = await cloudClient.register(serverUrl, {
        email: input.email,
        password: input.password,
        deviceName: input.deviceName,
        platform: currentDevicePlatform(),
        inviteCode: input.inviteCode?.trim() || undefined,
      });
      if (!res.ok) {
        throw toAppException(res.error);
      }
      localStore.setDeviceIdForEmail(res.value.user.email, res.value.device.id, serverUrl);
      localStore.setAuthSession({
        serverUrl,
        accessToken: res.value.accessToken,
        user: res.value.user,
        device: res.value.device,
      });
      localStore.claimUnownedDocuments(res.value.user.id);
      void syncEngine.syncNow('auth_register');
      return buildAuthState(localStore, defaultServerUrl);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.AUTH_LOGIN,
    logger,
    inputSchema: AuthLoginInputSchema,
    handler: async ({ input }) => {
      const serverUrl = input.serverUrl ?? defaultServerUrl;
      const existingDeviceId = localStore.getDeviceIdForEmail(input.email, serverUrl) ?? undefined;
      const res = await cloudClient.login(serverUrl, {
        email: input.email,
        password: input.password,
        deviceId: existingDeviceId,
        deviceName: input.deviceName,
        platform: currentDevicePlatform(),
      });
      if (!res.ok) {
        throw toAppException(res.error);
      }
      localStore.setDeviceIdForEmail(res.value.user.email, res.value.device.id, serverUrl);
      localStore.setAuthSession({
        serverUrl,
        accessToken: res.value.accessToken,
        user: res.value.user,
        device: res.value.device,
      });
      localStore.claimUnownedDocuments(res.value.user.id);
      void syncEngine.syncNow('auth_login');
      return buildAuthState(localStore, defaultServerUrl);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.AUTH_LOGOUT,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: (): Ack => {
      localStore.setAuthSession(null);
      return { accepted: true };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.SYNC_NOW,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => syncEngine.syncNow('manual'),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.SYNC_GET_STATUS,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => syncEngine.getStatus(),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.SETTINGS_GET,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => buildSettingsDto(localStore, defaultServerUrl),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.SETTINGS_SET_DEFAULT_SYNC_POLICY,
    logger,
    inputSchema: SettingsSetDefaultPolicyInputSchema,
    handler: ({ input }) => {
      const affected = localStore.setDefaultSyncPolicy(input.defaultSyncPolicy);
      if (affected > 0) {
        syncEngine.schedulePush();
      }
      return buildSettingsDto(localStore, defaultServerUrl);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.SETTINGS_SET_MIRROR_CONFIG,
    logger,
    inputSchema: SettingsSetMirrorConfigInputSchema,
    handler: ({ input }) => {
      localStore.setMirrorConfig({
        enabled: input.enabled,
        targetDir: input.targetDir.trim(),
      });
      return buildSettingsDto(localStore, defaultServerUrl);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.SETTINGS_PICK_MIRROR_DIR,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: async () => {
      const picked = await dialog.showOpenDialog({
        properties: ['openDirectory', 'createDirectory'],
      });
      return {
        canceled: picked.canceled,
        path: picked.canceled ? null : (picked.filePaths[0] ?? null),
      };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.SETTINGS_MIRROR_ALL,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => mdMirror.mirrorAll(),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.SETTINGS_CLEANUP_ORPHAN_BLOBS,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () =>
      runLocalBlobGc({
        localStore,
        casStore,
        logger,
        gracePeriodMs: 0,
      }),
  });
}
