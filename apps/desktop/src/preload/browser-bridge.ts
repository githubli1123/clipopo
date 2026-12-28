import { ipcRenderer } from 'electron';
import { z } from 'zod';
import {
  BrowserTabsStateSchema,
  BROWSER_TAB_STATE_PUSH_CHANNEL,
} from '../shared/browser-tabs-ipc.js';
import {
  BrowserClearCookiesResultSchema,
  BrowserCookieSiteSchema,
  DiagnosticsClearResultSchema,
  DiagnosticsStatusDtoSchema,
  DiagnosticsTraceNullableSchema,
  IPC_CHANNELS,
  parseAckEnvelope,
  parseTypedEnvelope,
  type ClipopoDesktopBridge,
} from '../shared/ipc.js';

export const browserAndDiagnosticsBridgeMethods: Pick<
  ClipopoDesktopBridge,
  | 'listBrowserCookieSites'
  | 'openBrowserWindow'
  | 'clearBrowserCookies'
  | 'browserTabsOpen'
  | 'browserTabsState'
  | 'browserTabsNavigate'
  | 'browserTabsActivate'
  | 'browserTabsClose'
  | 'browserTabsAction'
  | 'onBrowserTabsStatePush'
  | 'getDiagnosticsStatus'
  | 'setDiagnosticsUpload'
  | 'getDiagnosticTrace'
  | 'openDiagnosticsDir'
  | 'clearDiagnostics'
> = {
  listBrowserCookieSites: async () =>
    parseTypedEnvelope(
      z.array(BrowserCookieSiteSchema),
      await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_LIST_COOKIE_SITES),
    ),
  openBrowserWindow: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_OPEN_WINDOW, input)),
  clearBrowserCookies: async (input) =>
    parseTypedEnvelope(
      BrowserClearCookiesResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CLEAR_COOKIES, input),
    ),
  browserTabsOpen: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_OPEN, input)),
  browserTabsState: async () =>
    parseTypedEnvelope(
      BrowserTabsStateSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_STATE),
    ),
  browserTabsNavigate: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_NAVIGATE, input)),
  browserTabsActivate: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_ACTIVATE, input)),
  browserTabsClose: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_CLOSE, input)),
  browserTabsAction: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_ACTION, input)),
  onBrowserTabsStatePush: (listener) => {
    const handler = (_event: unknown, payload: unknown): void => {
      const parsed = BrowserTabsStateSchema.safeParse(payload);
      if (parsed.success) {
        listener(parsed.data);
      }
    };
    ipcRenderer.on(BROWSER_TAB_STATE_PUSH_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(BROWSER_TAB_STATE_PUSH_CHANNEL, handler);
    };
  },
  getDiagnosticsStatus: async () =>
    parseTypedEnvelope(
      DiagnosticsStatusDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_GET_STATUS),
    ),
  setDiagnosticsUpload: async (input) =>
    parseTypedEnvelope(
      DiagnosticsStatusDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_SET_UPLOAD, input),
    ),
  getDiagnosticTrace: async (query) =>
    parseTypedEnvelope(
      DiagnosticsTraceNullableSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_GET_TRACE, query),
    ),
  openDiagnosticsDir: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_OPEN_DIR, input)),
  clearDiagnostics: async () =>
    parseTypedEnvelope(
      DiagnosticsClearResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_CLEAR),
    ),
};
