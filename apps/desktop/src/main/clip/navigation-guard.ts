import type { LoggerPort } from '@clipopo/core';
import type { WebContents } from 'electron';
import { isAllowedCaptureNavigationUrl, isSafeExternalUrl } from './capturer-security.js';

export interface CaptureNavigationGuardOptions {
  readonly allowSafePopups?: boolean;
  readonly partition?: string;
  readonly muteAudio?: boolean;
  readonly cancelHttpAuth?: boolean;
}

function isHttpScheme(rawUrl: string): boolean {
  try {
    const protocol = new URL(rawUrl).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function logBlockedNavigation(
  logger: LoggerPort,
  eventName: string,
  url: string,
  isMainFrame: boolean,
): void {
  if (isHttpScheme(url)) {
    logger.warn('blocked unsafe capture navigation', { eventName, url, isMainFrame });
  } else {
    logger.debug('silently blocked custom protocol navigation', { eventName, url, isMainFrame });
  }
}

export function installCaptureNavigationGuard(
  webContents: WebContents,
  logger: LoggerPort,
  options?: CaptureNavigationGuardOptions,
): void {
  const allowSafePopups = options?.allowSafePopups === true;
  const muteAudio = options?.muteAudio ?? !allowSafePopups;
  const cancelHttpAuth = options?.cancelHttpAuth ?? !allowSafePopups;

  if (muteAudio) {
    webContents.setAudioMuted(true);
  }

  webContents.setWindowOpenHandler(({ url }) => {
    if (allowSafePopups && isSafeExternalUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            ...(options.partition ? { partition: options.partition } : {}),
          },
        },
      };
    }
    if (!isHttpScheme(url)) {
      logger.debug('silently blocked custom protocol window.open', { url });
    }
    return { action: 'deny' };
  });

  if (allowSafePopups) {
    webContents.on('did-create-window', (childWin) => {
      installCaptureNavigationGuard(childWin.webContents, logger, options);
    });
  }

  webContents.on('will-navigate', (event) => {
    if (!isAllowedCaptureNavigationUrl(event.url, true)) {
      event.preventDefault();
      logBlockedNavigation(logger, 'will-navigate', event.url, true);
    }
  });

  webContents.on('will-frame-navigate', (event) => {
    if (!isAllowedCaptureNavigationUrl(event.url, event.isMainFrame)) {
      event.preventDefault();
      logBlockedNavigation(logger, 'will-frame-navigate', event.url, event.isMainFrame);
    }
  });

  webContents.on('will-redirect', (event) => {
    if (!isAllowedCaptureNavigationUrl(event.url, event.isMainFrame)) {
      event.preventDefault();
      logBlockedNavigation(logger, 'will-redirect', event.url, event.isMainFrame);
    }
  });

  webContents.on('will-prevent-unload', (event) => {
    event.preventDefault();
  });

  if (cancelHttpAuth) {
    webContents.on('login', (event, _details, authInfo, callback) => {
      if (!authInfo.isProxy) {
        event.preventDefault();
        callback();
      }
    });
  }
}
