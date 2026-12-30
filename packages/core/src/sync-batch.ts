import {
  SYNC_PUSH_MAX_DOCS,
  SYNC_PUSH_MAX_REVOKES,
  type SyncPushDoc,
  type SyncRevokeItem,
} from '@clipopo/shared';
import type { SyncLocalDocument } from './sync-ports.js';

export const DEFAULT_SYNC_PUSH_BATCH_SIZE = 50;

export interface PushBatch {
  readonly docs: readonly SyncLocalDocument[];
  readonly revokes: readonly SyncLocalDocument[];
}

export function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  if (items.length === 0) {
    return [];
  }
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function buildClientMutationId(deviceId: string, docId: string, localRev: number): string {
  return `${deviceId}:${docId}:${localRev}`;
}

export function buildPushBatches(
  pendingDocs: readonly SyncLocalDocument[],
  pendingRevokes: readonly SyncLocalDocument[],
  docBatchSize: number = Math.min(DEFAULT_SYNC_PUSH_BATCH_SIZE, SYNC_PUSH_MAX_DOCS),
  revokeBatchSize: number = SYNC_PUSH_MAX_REVOKES,
): PushBatch[] {
  const docChunks = chunkArray(pendingDocs, Math.min(docBatchSize, SYNC_PUSH_MAX_DOCS));
  const revokeChunks = chunkArray(pendingRevokes, Math.min(revokeBatchSize, SYNC_PUSH_MAX_REVOKES));
  const totalBatches = Math.max(docChunks.length, revokeChunks.length);
  const batches: PushBatch[] = [];

  for (let i = 0; i < totalBatches; i += 1) {
    batches.push({
      docs: docChunks[i] ?? [],
      revokes: revokeChunks[i] ?? [],
    });
  }
  return batches;
}

export function toSyncPushDocs(
  docs: readonly SyncLocalDocument[],
  deviceId: string,
): SyncPushDoc[] {
  return docs.map((d) => ({
    id: d.id,
    kind: d.kind,
    title: d.title,
    contentMd: d.contentMd,
    ...(d.folderPath !== undefined ? { folderPath: d.folderPath } : {}),
    tags: [...d.tags],
    sourceUrl: d.sourceUrl,
    author: d.author,
    publishedAt: d.publishedAt,
    clipRule: d.clipRule,
    wordCount: d.wordCount,
    assetHashes: [...d.assetHashes],
    mediaManifest: d.mediaManifest ? [...d.mediaManifest] : [],
    baseVersion: d.baseVersion,
    deleted: d.deletedAt !== null,
    clientMutationId: buildClientMutationId(deviceId, d.id, d.localRev),
  }));
}

export function toSyncRevokeItems(revokes: readonly SyncLocalDocument[]): SyncRevokeItem[] {
  return revokes.map((d) => ({ id: d.id, baseVersion: d.baseVersion }));
}

export function collectUniqueDocHashes(docs: readonly SyncLocalDocument[]): string[] {
  const uniqueHashes = new Set<string>();
  for (const doc of docs) {
    for (const h of doc.assetHashes) {
      uniqueHashes.add(h.toLowerCase());
    }
    for (const item of doc.mediaManifest ?? []) {
      for (const h of [item.blobHash, item.posterBlobHash, item.motionBlobHash]) {
        if (h) {
          uniqueHashes.add(h.toLowerCase());
        }
      }
    }
  }
  return [...uniqueHashes];
}
