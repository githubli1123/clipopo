import { ipcRenderer } from 'electron';
import {
  IPC_CHANNELS,
  MarkdownExportResultSchema,
  MarkdownImportResultSchema,
  parseTypedEnvelope,
  type ClipopoDesktopBridge,
} from '../shared/ipc.js';

export const transferBridgeMethods: Pick<
  ClipopoDesktopBridge,
  'exportMarkdown' | 'importMarkdown'
> = {
  exportMarkdown: async (input) =>
    parseTypedEnvelope(
      MarkdownExportResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.TRANSFER_EXPORT_MARKDOWN, input),
    ),
  importMarkdown: async (input) =>
    parseTypedEnvelope(
      MarkdownImportResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.TRANSFER_IMPORT_MARKDOWN, input),
    ),
};
