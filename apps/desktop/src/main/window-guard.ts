import type { LoggerPort } from '@clipopo/core';
import { shell, type BrowserWindow } from 'electron';
import { isAllowedCaptureNavigationUrl } from './clip/capturer-security.js';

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
export function attachWindowNavigationGuard(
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
