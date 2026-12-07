import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { app, BrowserWindow } from 'electron';
import { loadDesktopEnv } from './env.js';
import { registerIpcHandlers } from './ipc.js';
import { createFileLogger } from './logger.js';
import { createSecureWebPreferences } from './security.js';

function createMainWindow(logger: LoggerPort): BrowserWindow {
  const win = new BrowserWindow({
    width: 1024,
    height: 720,
    show: false,
    webPreferences: createSecureWebPreferences(join(__dirname, '../preload/index.cjs')),
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    logger.fatal('renderer process gone', {
      reason: details.reason,
      exitCode: details.exitCode,
    });
  });

  win.on('unresponsive', () => {
    logger.warn('main window became unresponsive');
  });

  const env = loadDesktopEnv();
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

void app
  .whenReady()
  .then(() => {
    registerIpcHandlers(logger);
    createMainWindow(logger);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow(logger);
      }
    });
  })
  .catch((error: unknown) => {
    logger.fatal('failed to initialize desktop app', { error });
  });

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
