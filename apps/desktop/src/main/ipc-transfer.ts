import { stat } from 'node:fs/promises';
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
import {
  deleteLegacyLocalDocumentsByIds,
  getLegacyLocalDataSummary,
  listLegacyLocalDocuments,
} from './db/local-store-legacy.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { MdMirrorService } from './mirror/md-mirror.js';
import { runLocalBlobGc } from './storage/blob-gc.js';
import type { CasBlobStore } from './storage/cas-blob-store.js';
import type { SyncEngine } from './sync/sync-engine.js';
import { exportDocumentsToMarkdownDir } from './transfer/markdown-export.js';
import { importMarkdownDirectory, importMarkdownFiles } from './transfer/markdown-import.js';

export function registerTransferHandlers(deps: {
  readonly logger: LoggerPort;
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly mdMirror: MdMirrorService;
  readonly syncEngine: SyncEngine;
}): void {
  const { logger, localStore, casStore, mdMirror, syncEngine } = deps;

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

      const docs =
        input.scope === 'legacy_local'
          ? listLegacyLocalDocuments(localStore)
          : localStore.listDocuments({ includeDeleted: false });

      const result = await exportDocumentsToMarkdownDir({
        docs,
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
    handler: async ({ input }): Promise<LegacyLocalClearResultDto> => {
      const dirInfo = await stat(input.verifiedTargetDir).catch(() => null);
      if (!dirInfo?.isDirectory()) {
        throwAppError(
          'INVALID_INPUT',
          '无法确认已导出的 Markdown 备份目录存在，已取消清空以保护本地数据',
          { retryable: false },
        );
      }

      const deletedDocCount = deleteLegacyLocalDocumentsByIds(localStore, input.exportedDocIds);
      const gc = await runLocalBlobGc({
        localStore,
        casStore,
        logger,
        gracePeriodMs: 0,
      });
      return {
        deletedDocCount,
        freedBlobCount: gc.removedCount,
        freedBytes: gc.freedBytes,
      };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.TRANSFER_IMPORT_MARKDOWN,
    logger,
    inputSchema: ImportMarkdownInputSchema,
    handler: async ({ input }): Promise<MarkdownImportResultDto> => {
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

      const onDocumentChanged = (): void => syncEngine.schedulePush();
      const result =
        input.mode === 'directory'
          ? await importMarkdownDirectory({
              rootDir: paths[0]!,
              localStore,
              casStore,
              mdMirror,
              logger,
              onDocumentChanged,
            })
          : await importMarkdownFiles({
              filePaths: paths,
              localStore,
              casStore,
              mdMirror,
              logger,
              onDocumentChanged,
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
