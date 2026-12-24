import type { LoggerPort } from '@clipopo/core';
import type { BrowserTabService } from './browser/browser-tab-service.js';
import {
  BrowserTabActionInputSchema,
  BrowserTabActivateInputSchema,
  BrowserTabCloseInputSchema,
  BrowserTabNavigateInputSchema,
  BrowserTabOpenInputSchema,
} from '../shared/browser-tabs-ipc.js';
import { EmptyIpcInputSchema, IPC_CHANNELS } from '../shared/ipc.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';

export function registerBrowserTabHandlers(deps: {
  readonly logger: LoggerPort;
  readonly service: BrowserTabService;
}): void {
  const { logger, service } = deps;

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.BROWSER_TAB_OPEN,
    logger,
    inputSchema: BrowserTabOpenInputSchema,
    handler: ({ input }) => {
      service.openTab(input.url);
      return { accepted: true as const };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.BROWSER_TAB_STATE,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => service.getState(),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.BROWSER_TAB_NAVIGATE,
    logger,
    inputSchema: BrowserTabNavigateInputSchema,
    handler: ({ input }) => {
      service.navigateTab(input.tabId, input.url);
      return { accepted: true as const };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.BROWSER_TAB_ACTIVATE,
    logger,
    inputSchema: BrowserTabActivateInputSchema,
    handler: ({ input }) => {
      service.activateTab(input.tabId);
      return { accepted: true as const };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.BROWSER_TAB_CLOSE,
    logger,
    inputSchema: BrowserTabCloseInputSchema,
    handler: ({ input }) => {
      service.closeTab(input.tabId);
      return { accepted: true as const };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.BROWSER_TAB_ACTION,
    logger,
    inputSchema: BrowserTabActionInputSchema,
    handler: ({ input }) => {
      service.tabAction(input.tabId, input.action);
      return { accepted: true as const };
    },
  });
}
