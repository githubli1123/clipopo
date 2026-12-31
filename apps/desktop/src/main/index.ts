import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type { SiteSpec } from '@clipopo/shared';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import { app, BrowserWindow, nativeTheme, safeStorage } from 'electron';
import { selectClipWorkspace } from './clip/clip-session.js';
import { initClipUserAgentFallback } from './clip/clip-ua.js';
import { ClipQueueService } from './clip/clip-queue-service.js';
import { createRunner } from './clip/create-runner.js';
import { LocalStore } from './db/local-store.js';
import { createElectronSafeStorageCodec } from './db/secret-codec.js';
import {
  createDiagnosticsSubsystem,
  type DiagnosticsSubsystem,
} from './diagnostics/diagnostics-subsystem.js';
import { loadDesktopEnv, resolveDebugDumpEnabled, resolveDesktopProfile } from './env.js';
import { IPC_CHANNELS } from '../shared/ipc.js';
import { disposeBrowserTabService, getBrowserTabService } from './browser/browser-window-host.js';
import { registerIpcHandlers } from './ipc.js';
import { registerRunnerHandlers } from './ipc-runner.js';
import { registerBrowserTabHandlers } from './ipc-browser-tabs.js';
import { createFileLogger } from './logger.js';
import { resolveAppIconPath } from './app-icon.js';
import { MdMirrorService } from './mirror/md-mirror.js';
import { showAppWindowWhenReady } from './show-app-window.js';
import { createSecureWebPreferences } from './security.js';
import { attachWindowNavigationGuard } from './window-guard.js';
import {
  registerBlobProtocolHandler,
  registerBlobSchemePrivileges,
} from './storage/blob-protocol.js';
import { DEFAULT_BLOB_GC_GRACE_MS, runLocalBlobGc } from './storage/blob-gc.js';
import { AuthProfileStore } from './storage/auth-profile-store.js';
import { CasBlobStore } from './storage/cas-blob-store.js';
import { CloudBlobResolver } from './storage/cloud-blob-resolver.js';
import { DocumentMutations } from './document-mutations.js';
import { CloudApiClient } from './sync/cloud-client.js';
import { SyncEngine } from './sync/sync-engine.js';
import { createVideoSubsystem } from './video/video-subsystem.js';
import { createUpdaterSubsystem } from './updater/updater-subsystem.js';
import type { UpdateService } from './updater/update-service.js';
import type { VideoJobQueue } from './video/video-job-queue.js';

const env = loadDesktopEnv(
  undefined,
  app.isPackaged
    ? { packagedRoot: app.getAppPath() }
    : { devRoot: resolve(app.getAppPath(), '../..') },
);
const { profile, instanceName } = resolveDesktopProfile(app.isPackaged, env.debugInstance);
const profileRoot = app.commandLine.getSwitchValue('user-data-dir') || app.getPath('appData');
const profileDir = resolve(profileRoot, profile);
mkdirSync(profileDir, { recursive: true });
app.setPath('userData', profileDir);
app.setPath('sessionData', profileDir);

registerBlobSchemePrivileges();

function createMainWindow(
  logger: LoggerPort,
  onFocus: () => void,
  instanceName: string | null,
): BrowserWindow {
  const isMac = process.platform === 'darwin';
  const iconPath = !isMac
    ? resolveAppIconPath({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
      })
    : undefined;
  const win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 720,
    minHeight: 520,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#151517' : '#f8f8f9',
    ...(iconPath ? { icon: iconPath } : {}),
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 14 },
        }
      : {}),
    title: instanceName ? `Clipopo [${instanceName}]` : 'Clipopo',
    show: false,
    webPreferences: createSecureWebPreferences(join(__dirname, '../preload/index.cjs')),
  });

  showAppWindowWhenReady(win);

  win.on('focus', () => {
    onFocus();
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    logger.fatal('renderer process gone', {
      reason: details.reason,
      exitCode: details.exitCode,
    });
  });

  attachWindowNavigationGuard(win, logger, env.rendererDevUrl);

  win.on('unresponsive', () => {
    logger.warn('main window became unresponsive');
  });

  if (!app.isPackaged && env.rendererDevUrl) {
    const devUrl = env.rendererDevUrl;
    void win.loadURL(devUrl).catch((error: unknown) => {
      logger.error('failed to load renderer dev URL', { url: devUrl, error });
    });
  } else {
    const htmlPath = join(__dirname, '../renderer/index.html');
    void win.loadFile(htmlPath).catch((error: unknown) => {
      logger.error('failed to load renderer HTML file', { path: htmlPath, error });
    });
  }

  return win;
}

function registerProcessCrashHandlers(logger: LoggerPort): void {
  process.on('uncaughtException', (error) => {
    logger.fatal('uncaughtException in main process', { error });
  });

  process.on('unhandledRejection', (reason) => {
    logger.fatal('unhandledRejection in main process', { reason });
  });
}

const logger = createFileLogger({
  logDir: join(app.getPath('userData'), 'logs'),
  scope: 'desktop-main',
  enableConsole: !app.isPackaged,
});

registerProcessCrashHandlers(logger);

let activeLocalStore: LocalStore | null = null;
let activeSyncEngine: SyncEngine | null = null;
let activeClipQueue: ClipQueueService | null = null;
let activeVideoQueue: VideoJobQueue | null = null;
let activeDiagnostics: DiagnosticsSubsystem | null = null;
let activeUpdater: UpdateService | null = null;
let activeMainWindow: BrowserWindow | null = null;
let startupGcTimer: NodeJS.Timeout | null = null;

void app
  .whenReady()
  .then(() => {
    if (!app.isPackaged && process.platform === 'darwin') {
      const dockIconPath = resolveAppIconPath({
        isPackaged: false,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
      });
      if (dockIconPath) app.dock?.setIcon(dockIconPath);
    }
    initClipUserAgentFallback();
    const userDataDir = app.getPath('userData');
    const secretCodec = createElectronSafeStorageCodec(safeStorage, logger);
    const localStore = new LocalStore(join(userDataDir, 'clipopo.db'), {
      secretCodec,
      onWorkspaceChange() {
        getBrowserTabService(logger).closeAllTabs();
        selectClipWorkspace(localStore.getAuthSession());
        activeClipQueue?.resetWorkspace();
        activeVideoQueue?.resetWorkspace();
      },
    });
    selectClipWorkspace(localStore.getAuthSession());
    const authProfileStore = new AuthProfileStore(
      join(userDataDir, 'auth-profiles.json'),
      secretCodec,
    );
    const casStore = new CasBlobStore(join(userDataDir, 'blobs'), localStore);
    const mdMirror = new MdMirrorService(localStore, casStore, logger);
    const cloudClient = new CloudApiClient();
    const cloudBlobResolver = new CloudBlobResolver({
      localStore,
      casStore,
      cloudClient,
      logger,
    });
    const syncEngine = new SyncEngine(localStore, casStore, mdMirror, cloudClient, logger, {
      blobResolver: cloudBlobResolver,
    });
    const documents = new DocumentMutations(
      localStore,
      cloudClient,
      casStore,
      syncEngine,
      mdMirror,
      logger,
    );
    const getActiveSiteSpecs = (): readonly SiteSpec[] => {
      const cached = localStore.getCachedSiteSpecsList();
      return cached.length > 0 ? cached : getDefaultSiteSpecs();
    };
    const forceFullDump = resolveDebugDumpEnabled(env.debugDumpClip, app.isPackaged);
    const diagnostics = createDiagnosticsSubsystem({
      userDataDir,
      localStore,
      cloudClient,
      logger,
      appVersion: app.getVersion() || '0.0.0',
      forceFullDump,
    });
    const { client, runner, imageFetcher } = createRunner({
      logger,
      userDataDir,
      localStore,
      cas: casStore,
      syncEngine,
      getSiteSpecs: getActiveSiteSpecs,
      settings: () => videoSettingsStore.getSettings(),
      onChange: () => activeClipQueue?.wake(),
    });
    const clipQueue = new ClipQueueService({
      localStore,
      client,
      runner,
      syncEngine,
      repair: {
        localStore,
        casStore,
        documents,
        imageFetcher,
        traceRecorder: diagnostics.recorder,
        onTraceRecorded: (record) => diagnostics.handleArticleTraceRecorded(record),
      },
      onEmbeddedVideo: (doc, mediaId) => {
        activeVideoQueue?.enqueueEmbeddedBackfill({
          docId: doc.id,
          mediaId,
          displayTitle: doc.title,
          forceArchive: false,
        });
      },
      onUpdate: (event) => {
        if (activeMainWindow && !activeMainWindow.isDestroyed()) {
          activeMainWindow.webContents.send(IPC_CHANNELS.CLIP_QUEUE_UPDATE, event);
        }
      },
    });

    const {
      videoSettingsStore,
      toolchainResolver,
      remoteVideoRunner,
      videoQueue,
      transcriptCache,
    } = createVideoSubsystem({
      userDataDir,
      resourcesPath: app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'),
      toolOverrides: env.toolOverrides,
      localStore,
      casStore,
      documents,
      imageFetcher,
      logger,
      onQueueUpdate: (event) => {
        if (activeMainWindow && !activeMainWindow.isDestroyed()) {
          activeMainWindow.webContents.send(IPC_CHANNELS.VIDEO_QUEUE_UPDATE, event);
        }
      },
      onJobFinished: (event) => diagnostics.handleVideoJobFinished(event),
    });

    activeLocalStore = localStore;
    activeSyncEngine = syncEngine;
    activeClipQueue = clipQueue;
    activeVideoQueue = videoQueue;
    activeDiagnostics = diagnostics;

    const updater = createUpdaterSubsystem({
      userDataDir,
      updateServerUrl: env.updateServerUrl,
      enableDevUpdater: env.enableDevUpdater,
      logger,
      onStatusChange: (status) => {
        if (activeMainWindow && !activeMainWindow.isDestroyed()) {
          activeMainWindow.webContents.send(IPC_CHANNELS.UPDATER_STATUS_PUSH, status);
        }
      },
    });
    activeUpdater = updater;
    registerBlobProtocolHandler(casStore, { resolver: cloudBlobResolver, logger });
    const browserTabService = getBrowserTabService(logger);
    browserTabService.setSiteSpecsProvider(getActiveSiteSpecs);
    registerRunnerHandlers(logger, localStore, client, runner);
    registerBrowserTabHandlers({ logger, service: browserTabService });
    registerIpcHandlers(logger, {
      documents,
      localStore,
      casStore,
      mdMirror,
      clipQueue,
      videoQueue,
      remoteVideoRunner,
      videoSettingsStore,
      toolchainResolver,
      transcriptCache,
      cloudClient,
      syncEngine,
      authProfileStore,
      defaultServerUrl: env.serverUrl,
      instanceName,
      diagnostics,
      updater,
    });

    const triggerFocusSync = (): void => {
      void syncEngine.syncNow('focus');
    };

    activeMainWindow = createMainWindow(logger, triggerFocusSync, instanceName);
    activeMainWindow.on('closed', () => {
      activeMainWindow = null;
    });
    clipQueue.start();
    syncEngine.startPolling(30_000);
    void syncEngine.syncNow('startup');
    updater.start();
    diagnostics.scheduleStartupMaintenance();
    startupGcTimer = setTimeout(() => {
      startupGcTimer = null;
      void runLocalBlobGc({
        localStore,
        casStore,
        logger,
        gracePeriodMs: DEFAULT_BLOB_GC_GRACE_MS,
      }).catch((error: unknown) => {
        logger.warn('startup blob GC failed', { error });
      });
    }, 15_000);
    startupGcTimer.unref();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        activeMainWindow = createMainWindow(logger, triggerFocusSync, instanceName);
        activeMainWindow.on('closed', () => {
          activeMainWindow = null;
        });
      }
    });
  })
  .catch((error: unknown) => {
    logger.fatal('failed to initialize desktop app', { error });
  });

app.on('before-quit', () => {
  if (startupGcTimer) {
    clearTimeout(startupGcTimer);
    startupGcTimer = null;
  }
  activeDiagnostics?.dispose();
  activeUpdater?.dispose();
  disposeBrowserTabService();
  activeClipQueue?.dispose();
  activeVideoQueue?.dispose();
  activeSyncEngine?.stop();
  activeLocalStore?.close();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
