import { z } from 'zod';

export const BROWSER_TAB_OPEN_CHANNEL = 'clipopo:browser-tab:open';
export const BROWSER_TAB_STATE_CHANNEL = 'clipopo:browser-tab:state';
export const BROWSER_TAB_COMMAND_CHANNEL = 'clipopo:browser-tab:command';
export const BROWSER_TAB_NAVIGATE_CHANNEL = 'clipopo:browser-tab:navigate';
export const BROWSER_TAB_ACTIVEX_CHANNEL = 'clipopo:browser-tab:activate';
export const BROWSER_TAB_CLOSE_CHANNEL = 'clipopo:browser-tab:close';
export const BROWSER_TAB_ACTION_CHANNEL = 'clipopo:browser-tab:action';

export const BrowserTabOpenInputSchema = z.object({
  url: z.string().min(1).max(2000),
});

export const BrowserTabsStateSchema = z.object({
  tabs: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string(),
      url: z.string(),
      loading: z.boolean(),
      canGoBack: z.boolean(),
      canGoForward: z.boolean(),
    }),
  ),
  activeTabId: z.string().nullable(),
});

export type BrowserTabOpenInput = z.infer<typeof BrowserTabOpenInputSchema>;
export type BrowserTabsState = z.infer<typeof BrowserTabsStateSchema>;
export type BrowserTabSummary = BrowserTabsState['tabs'][number];

export const BrowserTabCommandInputSchema = z.object({
  url: z.string().min(1).max(2000),
});

export const BrowserTabNavigateInputSchema = z.object({
  tabId: z.string().min(1),
  url: z.string().min(1).max(2000),
});

export const BrowserTabActivateInputSchema = z.object({
  tabId: z.string().min(1),
});

export const BrowserTabCloseInputSchema = z.object({
  tabId: z.string().min(1),
});

export const BrowserTabActionInputSchema = z.object({
  tabId: z.string().min(1).optional(),
  action: z.enum(['back', 'forward', 'reload', 'stop']),
});

export const BrowserTabStateAckSchema = z.object({ accepted: z.boolean() });

export type BrowserTabNavigateInput = z.infer<typeof BrowserTabNavigateInputSchema>;
export type BrowserTabActivateInput = z.infer<typeof BrowserTabActivateInputSchema>;
export type BrowserTabCloseInput = z.infer<typeof BrowserTabCloseInputSchema>;
export type BrowserTabActionInput = z.infer<typeof BrowserTabActionInputSchema>;
