import type { LoggerPort } from '@clipopo/core';
import { throwAppError } from '@clipopo/shared';
import { dialog } from 'electron';
import {
  ClearLegacyLocalInputSchema,
  EmptyIpcInputSchema,
  ExportMarkdownInputSchema,
  ImportMarkdownInputSchema,
  IPC_CHANNELS,
  type LegacyLocalClearResultDto,
  type MarkdownExportResultDto,
  type MarkdownImportResultDto,
} from '../shared/ipc.js';
import type { LocalStore } from './db/local-store.js';
import { getLegacyLocalDataSummary } from './db/local-store-legacy.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { DocumentMutations } from './document-mutations.js';
import { createLegacyBackup } from './transfer/legacy-backup.js';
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
  const legacy = createLegacyBackup(localStore, casStore);

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.TRANSFER_GET_LEGACY_SUMMARY,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => getLegacyLocalDataSummary(localStore),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.TRANSFER_EXPORT_MARKDOWN,
    logger,
    inputSchema: ExportMarkdownInputSchema,
    handler: async ({ input }): Promise<MarkdownExportResultDto> => {
      const scope = localStore.workspaceSignal;
      let targetDir = input.targetDir?.trim();
      if (!targetDir) {
        const picked = await dialog.showOpenDialog({
          title:
            input.scope === 'legacy_local'
              ? '选择旧本地数据 Markdown 备份目录'
              : '选择 Markdown 导出目录',
          properties: ['openDirectory', 'createDirectory'],
        });
        if (picked.canceled || !picked.filePaths[0]) {
          return {
            canceled: true,
            targetDir: null,
            exportedCount: 0,
            assetCount: 0,
            exportedDocIds: [],
          };
        }
        targetDir = picked.filePaths[0];
      }

      scope.throwIfAborted();
      const result =
        input.scope === 'legacy_local'
          ? await legacy.backup(targetDir)
          : await exportDocumentsToMarkdownDir({
              docs: localStore.listDocuments({ includeDeleted: false }),
              targetDir,
              casStore,
            });
      return {
        canceled: false,
        targetDir: result.targetDir,
        exportedCount: result.exportedCount,
        assetCount: result.assetCount,
        exportedDocIds: [...result.exportedDocIds],
      };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.TRANSFER_CLEAR_LEGACY_LOCAL,
    logger,
    inputSchema: ClearLegacyLocalInputSchema,
    handler: ({ input }): Promise<LegacyLocalClearResultDto> => legacy.clear(input),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.TRANSFER_IMPORT_MARKDOWN,
    logger,
    inputSchema: ImportMarkdownInputSchema,
    handler: async ({ input }): Promise<MarkdownImportResultDto> => {
      const scope = localStore.workspaceSignal;
      if (!localStore.getAuthSession()) throwAppError('UNAUTHORIZED', '请先登录再导入 Markdown');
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
            errors: [],
          };
        }
        paths = picked.filePaths;
      }

      const createDocument: DocumentMutations['create'] = (input) => {
        scope.throwIfAborted();
        return documents.create(input);
      };
      const result =
        input.mode === 'directory'
          ? await importMarkdownDirectory({
              rootDir: paths[0]!,
              casStore,
              createDocument,
            })
          : await importMarkdownFiles({
              filePaths: paths,
              casStore,
              createDocument,
            });

      return {
        canceled: false,
        importedCount: result.importedCount,
        flattenedFolderCount: result.flattenedFolderCount,
        assetCount: result.assetCount,
        skippedCount: result.skippedCount,
        errors: [...result.errors],
      };
    },
  });
}
