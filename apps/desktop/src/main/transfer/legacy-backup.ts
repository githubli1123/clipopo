import { stat } from 'node:fs/promises';
import { throwAppError, type BlobHash } from '@clipopo/shared';
import type { ClearLegacyLocalInput } from '../../shared/ipc.js';
import type { LocalStore } from '../db/local-store.js';
import {
  deleteLegacyLocalDocumentsByIds,
  listLegacyLocalDocuments,
} from '../db/local-store-legacy.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import { exportDocumentsToMarkdownDir, type ExportedFile } from './markdown-export.js';

function requireNewExport(): never {
  throwAppError('INVALID_INPUT', '旧文档或备份文件已变化，未清空本地数据。请重新导出后再确认。');
}

export function createLegacyBackup(store: LocalStore, casStore: CasBlobStore) {
  let pending: {
    dir: string;
    signal: AbortSignal;
    revisions: Map<string, number>;
    files: ExportedFile[];
  } | null = null;

  async function backup(targetDir: string) {
    pending = null;
    const signal = store.workspaceSignal;
    const docs = listLegacyLocalDocuments(store);
    const files: ExportedFile[] = [];
    const result = await exportDocumentsToMarkdownDir({
      docs,
      targetDir,
      casStore,
      backupFiles: files,
    });
    signal.throwIfAborted();
    pending = {
      dir: result.targetDir,
      signal,
      files,
      revisions: new Map(docs.map((doc) => [doc.id, doc.localRev])),
    };
    return result;
  }

  async function clear({ verifiedTargetDir, exportedDocIds }: ClearLegacyLocalInput) {
    const exported = pending;
    if (
      !exported ||
      exported.signal.aborted ||
      exported.dir !== verifiedTargetDir ||
      new Set(exportedDocIds).size !== exported.revisions.size ||
      exportedDocIds.some((id) => !exported.revisions.has(id))
    )
      requireNewExport();

    for (const file of exported.files) {
      const current = await stat(file.path).catch(() => null);
      if (!current?.isFile() || current.size !== file.size || current.mtimeMs !== file.mtimeMs)
        requireNewExport();
    }
    if (exported !== pending || exported.signal.aborted) requireNewExport();
    const docs = listLegacyLocalDocuments(store);
    if (
      docs.length !== exported.revisions.size ||
      docs.some((doc) => exported.revisions.get(doc.id) !== doc.localRev)
    )
      requireNewExport();
    pending = null;
    const deletedDocCount = deleteLegacyLocalDocumentsByIds(store, exportedDocIds);
    const referenced = store.getReferencedBlobHashesAllAccounts();
    let freedBlobCount = 0;
    let freedBytes = 0;
    for (const hash of new Set(docs.flatMap((doc) => doc.assetHashes))) {
      if (referenced.has(hash)) continue;
      const meta = store.getBlobMeta(hash);
      if (meta && (await casStore.remove(hash as BlobHash)).ok) {
        freedBlobCount++;
        freedBytes += meta.byteSize;
      }
    }
    return { deletedDocCount, freedBlobCount, freedBytes };
  }
  return { backup, clear };
}
