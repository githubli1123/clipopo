import type { LoggerPort } from '@clipopo/core';
import { dialog } from 'electron';
import {
  ExportMarkdownInputSchema,
  ImportMarkdownInputSchema,
  IPC_CHANNELS,
  type MarkdownExportResultDto,
  type MarkdownImportResultDto,
} from '../shared/ipc.js';
import type { LocalStore } from './db/local-store.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { DocumentMutations } from './document-mutations.js';
import type { CasBlobStore } from './storage/cas-blob-store.js';
import { exportDocumentsToMarkdownDir } from './transfer/markdown-export.js';
import { importMarkdownDirectory, importMarkdownFiles } from './transfer/markdown-import.js';

export function registerTransferHandlers(deps: {
  readonly logger: LoggerPort;
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly documents: DocumentMutations;
}): void {
  const { logger, localStore, casStore, documents } = deps;

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.TRANSFER_EXPORT_MARKDOWN,
    logger,
    inputSchema: ExportMarkdownInputSchema,
    handler: async ({ input }): Promise<MarkdownExportResultDto> => {
      const scope = localStore.workspaceSignal;
      localStore.requireAuthSession();
      let targetDir = input.targetDir?.trim();
      if (!targetDir) {
        const picked = await dialog.showOpenDialog({
          title: '选择 Markdown 导出目录',
          properties: ['openDirectory', 'createDirectory'],
        });
        if (picked.canceled || !picked.filePaths[0]) {
          return {
            canceled: true,
            targetDir: null,
            exportedCount: 0,
            assetCount: 0,
          };
        }
        targetDir = picked.filePaths[0];
      }

      scope.throwIfAborted();
      const result = await exportDocumentsToMarkdownDir({
        docs: localStore.listDocuments(),
        targetDir,
        casStore,
        signal: scope,
      });
      return { canceled: false, ...result };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.TRANSFER_IMPORT_MARKDOWN,
    logger,
    inputSchema: ImportMarkdownInputSchema,
    handler: async ({ input }): Promise<MarkdownImportResultDto> => {
      const scope = localStore.workspaceSignal;
      localStore.requireAuthSession();
      let paths = input.paths;
      if (!paths || paths.length === 0) {
        const picked = await dialog.showOpenDialog({
          title:
            input.mode === 'directory'
              ? '选择要导入的 Markdown 文件夹'
              : '选择要导入的 Markdown 文件',
          properties:
            input.mode === 'directory' ? ['openDirectory'] : ['openFile', 'multiSelections'],
          ...(input.mode === 'files'
            ? { filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }] }
            : {}),
        });
        if (picked.canceled || picked.filePaths.length === 0) {
          return {
            canceled: true,
            importedCount: 0,
            flattenedFolderCount: 0,
            assetCount: 0,
            skippedCount: 0,
            attachmentIssues: [],
            errors: [],
          };
        }
        paths = picked.filePaths;
      }

      scope.throwIfAborted();
      const transfer = {
        casStore,
        signal: scope,
        createDocument: documents.create.bind(documents),
      };
      const result =
        input.mode === 'directory'
          ? await importMarkdownDirectory({ rootDir: paths[0]!, ...transfer })
          : await importMarkdownFiles({ filePaths: paths, ...transfer });

      return {
        canceled: false,
        importedCount: result.importedCount,
        flattenedFolderCount: result.flattenedFolderCount,
        assetCount: result.assetCount,
        skippedCount: result.skippedCount,
        attachmentIssues: [...result.attachmentIssues],
        errors: [...result.errors],
      };
    },
  });
}
