import {
  recycleBinExpiresAt,
  extractBlobHashesFromMediaManifest,
  throwAppError,
  type DocumentMediaItemPatch,
  type PatchDocumentMetadataRequest,
  type RestoreDocumentsResponse,
  type SyncPushAck,
} from '@clipopo/shared';
import { and, eq } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { documents } from '../db/schema.js';
import {
  allocateUserSyncSeq,
  collectVerifiedDocumentHashes,
  findVerifiedCloudBlobHashes,
  lockUserRow,
  mergeMediaItemWithCloudVerification,
  toSyncAck,
} from './pg-document-helpers.js';

export async function patchDocumentMetadataTx(
  db: ServerDb,
  userId: string,
  docId: string,
  patch: PatchDocumentMetadataRequest,
  now: Date,
): Promise<SyncPushAck> {
  return db.transaction(async (tx) => {
    await lockUserRow(tx, userId);
    const existing = (
      await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, docId), eq(documents.userId, userId)))
        .limit(1)
    )[0];
    if (!existing) {
      throwAppError('NOT_FOUND', `Document ${docId} not found`, { retryable: false });
    }
    if (existing.deletedAt !== null) {
      throwAppError('CONFLICT', `Document ${docId} is deleted`, { retryable: false });
    }

    const nextSeq = await allocateUserSyncSeq(tx, userId);
    const [updated] = await tx
      .update(documents)
      .set({
        ...(patch.folderPath !== undefined ? { folderPath: patch.folderPath } : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        version: existing.version + 1,
        syncSeq: nextSeq,
        updatedAt: now,
      })
      .where(and(eq(documents.id, docId), eq(documents.userId, userId)))
      .returning();
    if (!updated) throw new Error(`Failed to patch metadata for ${docId}`);
    return toSyncAck(updated);
  });
}

export async function patchDocumentMediaTx(
  db: ServerDb,
  userId: string,
  docId: string,
  items: readonly DocumentMediaItemPatch[],
  now: Date,
): Promise<SyncPushAck> {
  return db.transaction(async (tx) => {
    await lockUserRow(tx, userId);
    const existing = (
      await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, docId), eq(documents.userId, userId)))
        .limit(1)
    )[0];
    if (!existing) {
      throwAppError('NOT_FOUND', `Document ${docId} not found`, { retryable: false });
    }
    if (existing.deletedAt !== null) {
      throwAppError('CONFLICT', `Document ${docId} is deleted`, { retryable: false });
    }

    const candidateHashes: string[] = [];
    for (const item of items) {
      const asset = existing.mediaManifest?.find((a) => a.id === item.mediaId);
      if (!asset) throwAppError('CONFLICT', '媒体已移除，请刷新文档');
      if (item.expectedBlobHash !== undefined && item.expectedBlobHash !== (asset.blobHash ?? null))
        throwAppError('CONFLICT', '原片已变更，请刷新后再操作');
      if (
        item.blobHash === null &&
        asset.blobHash &&
        ['video', 'embed', 'audio'].includes(asset.kind)
      ) {
        if (item.expectedBlobHash !== asset.blobHash || !/^https?:\/\//i.test(asset.sourceUrl))
          throwAppError('CONFLICT', '请确认有远程来源的当前原片后再移除');
      }
      if (item.blobHash) candidateHashes.push(item.blobHash);
      if (item.posterBlobHash) candidateHashes.push(item.posterBlobHash);
      if (item.motionBlobHash) candidateHashes.push(item.motionBlobHash);
    }
    const patchById = new Map(items.map((item) => [item.mediaId, item]));
    // A repair may upload only one half of a Live Photo. Recheck its existing half, too.
    for (const asset of existing.mediaManifest ?? []) {
      if (asset.kind !== 'live_photo' || !patchById.has(asset.id)) continue;
      if (asset.blobHash) candidateHashes.push(asset.blobHash);
      if (asset.motionBlobHash) candidateHashes.push(asset.motionBlobHash);
    }
    const verified = await findVerifiedCloudBlobHashes(tx, userId, candidateHashes);
    for (const item of items) {
      if (item.blobHash && !verified.has(item.blobHash.toLowerCase()))
        throwAppError('INVALID_INPUT', '未找到已上传的媒体文件');
    }
    const nextManifest = (existing.mediaManifest ?? []).map((asset) => {
      const patch = patchById.get(asset.id);
      return patch ? mergeMediaItemWithCloudVerification(asset, patch, verified) : asset;
    });
    const priorMedia = new Set(extractBlobHashesFromMediaManifest(existing.mediaManifest ?? []));
    const nextAssetHashes = collectVerifiedDocumentHashes(
      existing.assetHashes.filter((hash) => !priorMedia.has(hash)),
      existing.contentMd,
      nextManifest,
    );
    const nextSeq = await allocateUserSyncSeq(tx, userId);
    const [updated] = await tx
      .update(documents)
      .set({
        mediaManifest: nextManifest,
        assetHashes: nextAssetHashes,
        version: existing.version + 1,
        syncSeq: nextSeq,
        updatedAt: now,
      })
      .where(and(eq(documents.id, docId), eq(documents.userId, userId)))
      .returning();
    if (!updated) throw new Error(`Failed to patch media for ${docId}`);
    return toSyncAck(updated);
  });
}

export async function restoreDocumentsTx(
  db: ServerDb,
  userId: string,
  ids: readonly string[],
  now: Date,
): Promise<RestoreDocumentsResponse> {
  return db.transaction(async (tx) => {
    await lockUserRow(tx, userId);
    const restored: SyncPushAck[] = [];
    const notFound: string[] = [];

    for (const id of [...new Set(ids)]) {
      const existing = (
        await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.userId, userId)))
          .limit(1)
      )[0];
      if (!existing) {
        notFound.push(id);
        continue;
      }
      if (existing.deletedAt === null) {
        restored.push(toSyncAck(existing));
        continue;
      }
      const expiresIso = recycleBinExpiresAt(existing.deletedAt.toISOString());
      if (!expiresIso || now.getTime() >= Date.parse(expiresIso)) {
        notFound.push(id);
        continue;
      }
      const nextSeq = await allocateUserSyncSeq(tx, userId);
      const [updated] = await tx
        .update(documents)
        .set({
          deletedAt: null,
          version: existing.version + 1,
          syncSeq: nextSeq,
          updatedAt: now,
        })
        .where(and(eq(documents.id, id), eq(documents.userId, userId)))
        .returning();
      if (updated) restored.push(toSyncAck(updated));
    }

    return { restored, notFound };
  });
}

export async function rollbackDocumentSnapshotTx(
  db: ServerDb,
  userId: string,
  docId: string,
  now: Date,
): Promise<SyncPushAck> {
  return db.transaction(async (tx) => {
    await lockUserRow(tx, userId);
    const existing = (
      await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, docId), eq(documents.userId, userId)))
        .limit(1)
    )[0];
    if (!existing) {
      throwAppError('NOT_FOUND', `Document ${docId} not found`, { retryable: false });
    }
    if (existing.deletedAt !== null) {
      throwAppError('CONFLICT', `Document ${docId} is deleted`, { retryable: false });
    }
    if (!existing.previousSnapshot) {
      throwAppError('NOT_FOUND', `No rollback snapshot available for document ${docId}`, {
        retryable: false,
      });
    }

    const snap = existing.previousSnapshot;
    const nextSeq = await allocateUserSyncSeq(tx, userId);
    const [updated] = await tx
      .update(documents)
      .set({
        title: snap.title,
        contentMd: snap.contentMd,
        wordCount: snap.wordCount,
        mediaManifest: snap.mediaManifest,
        assetHashes: snap.assetHashes,
        previousSnapshot: null,
        version: existing.version + 1,
        syncSeq: nextSeq,
        updatedAt: now,
      })
      .where(and(eq(documents.id, docId), eq(documents.userId, userId)))
      .returning();
    if (!updated) throw new Error(`Failed to rollback document ${docId}`);
    return toSyncAck(updated);
  });
}
