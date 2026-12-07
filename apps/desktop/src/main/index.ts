import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';
import { loadDesktopEnv } from './env.js';
import { registerIpcHandlers } from './ipc.js';
import { createSecureWebPreferences } from './security.js';

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1024,
    height: 720,
    show: false,
    webPreferences: createSecureWebPreferences(join(__dirname, '../preload/index.cjs')),
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  const env = loadDesktopEnv();
  if (!app.isPackaged && env.rendererDevUrl) {
    void win.loadURL(env.rendererDevUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return win;
}

void app.whenReady().then(() => {
  registerIpcHandlers();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
