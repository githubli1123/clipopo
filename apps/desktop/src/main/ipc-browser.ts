import type { LoggerPort } from '@clipopo/core';
import {
  BrowserClearCookiesInputSchema,
  BrowserOpenWindowInputSchema,
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  type Ack,
  type BrowserClearCookiesResult,
} from '../shared/ipc.js';
import { getBrowserTabService } from './browser/browser-window-host.js';
import {
  clearClipSessionCookies,
  listClipSessionCookieSites,
  openClipSessionBrowserWindow,
} from './clip/browser-session-manager.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';

export function registerBrowserHandlers(deps: { readonly logger: LoggerPort }): void {
  const { logger } = deps;

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.BROWSER_LIST_COOKIE_SITES,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => listClipSessionCookieSites(),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.BROWSER_OPEN_WINDOW,
    logger,
    inputSchema: BrowserOpenWindowInputSchema,
    handler: async ({ input }): Promise<Ack> => {
      await openClipSessionBrowserWindow(input.url, logger, getBrowserTabService(logger));
      return { accepted: true };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.BROWSER_CLEAR_COOKIES,
    logger,
    inputSchema: BrowserClearCookiesInputSchema,
    handler: async ({ input }): Promise<BrowserClearCookiesResult> => {
      const removedCount = await clearClipSessionCookies(input.domain);
      return { removedCount };
    },
  });
}
