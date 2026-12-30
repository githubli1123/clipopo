import { ipcRenderer } from 'electron';
import {
  IPC_CHANNELS,
  LegacyLocalClearResultSchema,
  LegacyLocalDataSummarySchema,
  MarkdownExportResultSchema,
  MarkdownImportResultSchema,
  parseTypedEnvelope,
  type ClipopoDesktopBridge,
} from '../shared/ipc.js';

export const transferBridgeMethods: Pick<
  ClipopoDesktopBridge,
  'getLegacyLocalDataSummary' | 'exportMarkdown' | 'clearLegacyLocalData' | 'importMarkdown'
> = {
  getLegacyLocalDataSummary: async () =>
    parseTypedEnvelope(
      LegacyLocalDataSummarySchema,
      await ipcRenderer.invoke(IPC_CHANNELS.TRANSFER_GET_LEGACY_SUMMARY),
    ),
  exportMarkdown: async (input) =>
    parseTypedEnvelope(
      MarkdownExportResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.TRANSFER_EXPORT_MARKDOWN, input),
    ),
  clearLegacyLocalData: async (input) =>
    parseTypedEnvelope(
      LegacyLocalClearResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.TRANSFER_CLEAR_LEGACY_LOCAL, input),
    ),
  importMarkdown: async (input) =>
    parseTypedEnvelope(
      MarkdownImportResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.TRANSFER_IMPORT_MARKDOWN, input),
    ),
};
