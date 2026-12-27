import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type { SiteSpec } from '@clipopo/shared';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import { app, BrowserWindow, safeStorage, shell } from 'electron';
import { isAllowedCaptureNavigationUrl } from './clip/capturer-security.js';
import { initClipUserAgentFallback } from './clip/clip-ua.js';
import { createClipDebugDumper } from './clip/clip-debug-dumper.js';
import { ClipQueueService } from './clip/clip-queue-service.js';
import { ClipService } from './clip/clip-service.js';
import { createElectronCapturer } from './clip/electron-capturer.js';
import { LocalStore } from './db/local-store.js';
import { createElectronSafeStorageCodec } from './db/secret-codec.js';
import {
  createDiagnosticsSubsystem,
  type DiagnosticsSubsystem,
} from './diagnostics/diagnostics-subsystem.js';
import { loadDesktopEnv, resolveDebugDumpEnabled } from './env.js';
import { IPC_CHANNELS } from '../shared/ipc.js';
import { disposeBrowserTabService, getBrowserTabService } from './browser/browser-window-host.js';
import { registerIpcHandlers } from './ipc.js';
import { registerBrowserTabHandlers } from './ipc-browser-tabs.js';
import { createFileLogger } from './logger.js';
import { MdMirrorService } from './mirror/md-mirror.js';
import { createSecureWebPreferences } from './security.js';
import {
  registerBlobProtocolHandler,
  registerBlobSchemePrivileges,
} from './storage/blob-protocol.js';
import { DEFAULT_BLOB_GC_GRACE_MS, runLocalBlobGc } from './storage/blob-gc.js';
import { AuthProfileStore } from './storage/auth-profile-store.js';
import { CasBlobStore } from './storage/cas-blob-store.js';
import { CloudBlobResolver } from './storage/cloud-blob-resolver.js';
import { CloudApiClient } from './sync/cloud-client.js';
import { SyncEngine } from './sync/sync-engine.js';
import { createVideoSubsystem } from './video/video-subsystem.js';
import type { VideoJobQueue } from './video/video-job-queue.js';

const env = loadDesktopEnv();
if (env.debugInstance) {
  app.setPath('userData', join(app.getPath('appData'), `clipopo-desktop-${env.debugInstance}`));
}

registerBlobSchemePrivileges();

const EXTERNAL_URL_RE = /^(https?:\/\/|mailto:)/i;

function openExternalSafely(url: string): void {
  if (EXTERNAL_URL_RE.test(url)) {
    void shell.openExternal(url).catch(() => undefined);
  }
}

function isInternalWindowUrl(url: string, devUrl: string | null | undefined): boolean {
  if (url.startsWith('file://')) {
    return true;
  }
  return typeof devUrl === 'string' && devUrl.length > 0 && url.startsWith(devUrl);
}

/**
 * 主窗口导航边界：应用内一律禁止 window.open / 导航劫持，剪藏外链经
 * shell 用系统浏览器打开，防止任意网页在 Electron 窗口内获得 Node 权限。
 */
function attachWindowNavigationGuard(
  win: BrowserWindow,
  logger: LoggerPort,
  devUrl: string | null | undefined,
): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isInternalWindowUrl(url, devUrl)) {
      openExternalSafely(url);
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isInternalWindowUrl(url, devUrl)) {
      return;
    }
    event.preventDefault();
    logger.warn('blocked main window navigation', { url });
    openExternalSafely(url);
  });
  win.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && !isAllowedCaptureNavigationUrl(event.url, false)) {
      event.preventDefault();
      logger.debug('blocked main window subframe navigation', { url: event.url });
    }
  });
  win.webContents.on('will-redirect', (event) => {
    if (event.isMainFrame && !isInternalWindowUrl(event.url, devUrl)) {
      event.preventDefault();
      logger.warn('blocked main window redirect', { url: event.url });
      openExternalSafely(event.url);
    } else if (!event.isMainFrame && !isAllowedCaptureNavigationUrl(event.url, false)) {
      event.preventDefault();
      logger.debug('blocked main window subframe redirect', { url: event.url });
    }
  });
}

function createMainWindow(
  logger: LoggerPort,
  onFocus: () => void,
  instanceName: string | null,
): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 780,
    title: instanceName ? `Clipopo [${instanceName}]` : 'Clipopo',
    show: false,
    webPreferences: createSecureWebPreferences(join(__dirname, '../preload/index.cjs')),
  });

  win.once('ready-to-show', () => {
    win.show();
  });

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
let activeMainWindow: BrowserWindow | null = null;
let startupGcTimer: NodeJS.Timeout | null = null;

void app
  .whenReady()
  .then(() => {
    initClipUserAgentFallback();
    const appDataDir = app.getPath('appData');
    const userDataDir = app.getPath('userData');
    const instanceName = env.debugInstance ?? null;
    const secretCodec = createElectronSafeStorageCodec(safeStorage, logger);
    const localStore = new LocalStore(join(userDataDir, 'clipopo.db'), {
      secretCodec,
      onWorkspaceChange() {
        activeClipQueue?.resetWorkspace();
        activeVideoQueue?.resetWorkspace();
      },
    });
    const authProfileStore = new AuthProfileStore(
      join(appDataDir, 'clipopo-shared', 'auth-profiles.json'),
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
    const getActiveSiteSpecs = (): readonly SiteSpec[] => {
      const cached = localStore.getCachedSiteSpecsList();
      return cached.length > 0 ? cached : getDefaultSiteSpecs();
    };
    const { capturer, imageFetcher } = createElectronCapturer(logger, {
      getSiteSpecs: getActiveSiteSpecs,
    });
    const forceFullDump = resolveDebugDumpEnabled(env.debugDumpClip, app.isPackaged);
    const diagnostics = createDiagnosticsSubsystem({
      userDataDir,
      localStore,
      cloudClient,
      logger,
      appVersion: app.getVersion() || '0.0.0',
      forceFullDump,
    });
    const debugDumper = forceFullDump
      ? createClipDebugDumper({
          rootDir: join(userDataDir, 'debug-clips'),
          logger,
        })
      : undefined;
    const clipService = new ClipService({
      localStore,
      casStore,
      mdMirror,
      cloudClient,
      capturer,
      imageFetcher,
      logger,
      debugDumper,
      traceRecorder: diagnostics.recorder,
      onTraceRecorded: (record) => diagnostics.handleArticleTraceRecorded(record),
      onDocumentChanged: () => syncEngine.schedulePush(),
      onEmbeddedVideosDiscovered: (doc, mediaIds) => {
        for (const mediaId of mediaIds) {
          activeVideoQueue?.enqueueEmbeddedBackfill({
            docId: doc.id,
            mediaId,
            displayTitle: doc.title,
            forceArchive: false,
          });
        }
      },
      onProgress: (event) => {
        if (activeMainWindow && !activeMainWindow.isDestroyed()) {
          activeMainWindow.webContents.send(IPC_CHANNELS.CLIP_PROGRESS, event);
        }
      },
    });

    const clipQueue = new ClipQueueService({
      clipService,
      logger,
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
      secretCodec,
      casStore,
      mdMirror,
      imageFetcher,
      logger,
      onDocumentChanged: () => syncEngine.schedulePush(),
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

    registerBlobProtocolHandler(casStore, { resolver: cloudBlobResolver, logger });
    const browserTabService = getBrowserTabService(logger);
    browserTabService.setSiteSpecsProvider(getActiveSiteSpecs);
    registerBrowserTabHandlers({ logger, service: browserTabService });
    registerIpcHandlers(logger, {
      localStore,
      casStore,
      mdMirror,
      clipService,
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
    });

    const triggerFocusSync = (): void => {
      void syncEngine.syncNow('focus');
    };

    activeMainWindow = createMainWindow(logger, triggerFocusSync, instanceName);
    activeMainWindow.on('closed', () => {
      activeMainWindow = null;
    });
    syncEngine.startPolling(30_000);
    void syncEngine.syncNow('startup');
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
