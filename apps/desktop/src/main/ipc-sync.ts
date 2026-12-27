import type { LoggerPort } from '@clipopo/core';
import {
  throwAppError,
  toAppException,
  type AuthSessionResponse,
  type DevicePlatform,
} from '@clipopo/shared';
import { dialog } from 'electron';
import {
  AuthLoginInputSchema,
  AuthProfileIdInputSchema,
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
import type { AuthProfileStore } from './storage/auth-profile-store.js';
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

function buildSettingsDto(
  localStore: LocalStore,
  defaultServerUrl: string,
  instanceName: string | null,
): DesktopSettingsDto {
  const mirror = localStore.getMirrorConfig();
  const session = localStore.getAuthSession();
  return {
    defaultSyncPolicy: localStore.getDefaultSyncPolicy(),
    mirrorEnabled: mirror.enabled,
    mirrorTargetDir: mirror.targetDir,
    serverUrl: session?.serverUrl ?? defaultServerUrl,
    instanceName,
  };
}

function finalizeAuthSuccess(deps: {
  readonly localStore: LocalStore;
  readonly authProfileStore: AuthProfileStore;
  readonly syncEngine: SyncEngine;
  readonly defaultServerUrl: string;
  readonly serverUrl: string;
  readonly authValue: AuthSessionResponse;
  readonly deviceName: string;
  readonly password: string;
  readonly rememberPassword: boolean;
  readonly syncReason: string;
}): DesktopAuthState {
  deps.localStore.setDeviceIdForEmail(
    deps.authValue.user.email,
    deps.authValue.device.id,
    deps.serverUrl,
  );
  deps.localStore.setAuthSession({
    serverUrl: deps.serverUrl,
    accessToken: deps.authValue.accessToken,
    user: deps.authValue.user,
    device: deps.authValue.device,
  });
  deps.authProfileStore.save({
    serverUrl: deps.serverUrl,
    email: deps.authValue.user.email,
    deviceName: deps.deviceName,
    password: deps.password,
    rememberPassword: deps.rememberPassword,
  });
  deps.localStore.claimUnownedDocuments(deps.authValue.user.id);
  void deps.syncEngine.syncNow(deps.syncReason);
  return buildAuthState(deps.localStore, deps.defaultServerUrl);
}

export function registerAuthSyncAndSettingsHandlers(deps: {
  readonly logger: LoggerPort;
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly mdMirror: MdMirrorService;
  readonly cloudClient: CloudApiClient;
  readonly syncEngine: SyncEngine;
  readonly authProfileStore: AuthProfileStore;
  readonly defaultServerUrl: string;
  readonly instanceName: string | null;
}): void {
  const {
    logger,
    localStore,
    casStore,
    mdMirror,
    cloudClient,
    syncEngine,
    authProfileStore,
    defaultServerUrl,
    instanceName,
  } = deps;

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
      return finalizeAuthSuccess({
        localStore,
        authProfileStore,
        syncEngine,
        defaultServerUrl,
        serverUrl,
        authValue: res.value,
        deviceName: input.deviceName,
        password: input.password,
        rememberPassword: input.rememberPassword ?? true,
        syncReason: 'auth_register',
      });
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
      return finalizeAuthSuccess({
        localStore,
        authProfileStore,
        syncEngine,
        defaultServerUrl,
        serverUrl,
        authValue: res.value,
        deviceName: input.deviceName,
        password: input.password,
        rememberPassword: input.rememberPassword ?? true,
        syncReason: 'auth_login',
      });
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
    channel: IPC_CHANNELS.AUTH_LIST_PROFILES,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => authProfileStore.list(),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.AUTH_LOGIN_PROFILE,
    logger,
    inputSchema: AuthProfileIdInputSchema,
    handler: async ({ input }) => {
      const creds = authProfileStore.getCredentials(input.profileId);
      if (!creds) {
        throwAppError('NOT_FOUND', 'Saved auth profile not found', { retryable: false });
      }
      if (!creds.password) {
        throwAppError('INVALID_INPUT', '无法读取已保存的密码，请手动输入密码登录', {
          retryable: false,
        });
      }
      const existingDeviceId =
        localStore.getDeviceIdForEmail(creds.email, creds.serverUrl) ?? undefined;
      const res = await cloudClient.login(creds.serverUrl, {
        email: creds.email,
        password: creds.password,
        deviceId: existingDeviceId,
        deviceName: creds.deviceName,
        platform: currentDevicePlatform(),
      });
      if (!res.ok) {
        throw toAppException(res.error);
      }
      return finalizeAuthSuccess({
        localStore,
        authProfileStore,
        syncEngine,
        defaultServerUrl,
        serverUrl: creds.serverUrl,
        authValue: res.value,
        deviceName: creds.deviceName,
        password: creds.password,
        rememberPassword: true,
        syncReason: 'auth_login_profile',
      });
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.AUTH_DELETE_PROFILE,
    logger,
    inputSchema: AuthProfileIdInputSchema,
    handler: ({ input }): Ack => {
      authProfileStore.remove(input.profileId);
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
    handler: () => buildSettingsDto(localStore, defaultServerUrl, instanceName),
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
      return buildSettingsDto(localStore, defaultServerUrl, instanceName);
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
      return buildSettingsDto(localStore, defaultServerUrl, instanceName);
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
