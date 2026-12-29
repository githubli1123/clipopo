import type {
  DocumentMediaItemPatch,
  PatchDocumentMetadataRequest,
  RestoreDocumentsResponse,
  SyncConflict,
  SyncPullResponse,
  SyncPushAck,
  SyncPushDoc,
  SyncRejected,
  SyncRevokeAck,
  SyncRevokeItem,
} from '@clipopo/shared';
import { and, asc, eq, gt } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { documents } from '../db/schema.js';
import {
  allocateUserSyncSeq,
  lockUserRow,
  toBodySnapshot,
  toCloudDocument,
  toSyncAck,
} from './pg-document-helpers.js';
import {
  patchDocumentMediaTx,
  patchDocumentMetadataTx,
  restoreDocumentsTx,
  rollbackDocumentSnapshotTx,
} from './pg-document-mutations.js';
import type { DocumentRepository } from './types.js';

export class PgDocumentRepository implements DocumentRepository {
  constructor(private readonly db: ServerDb) {}

  async pushDoc(
    userId: string,
    doc: SyncPushDoc,
    now = new Date(),
  ): Promise<
    | { readonly kind: 'synced'; readonly ack: SyncPushAck }
    | { readonly kind: 'conflict'; readonly conflict: SyncConflict }
    | { readonly kind: 'rejected'; readonly rejected: SyncRejected }
  > {
    return this.db.transaction(async (tx) => {
      await lockUserRow(tx, userId);

      const existing = (
        await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, doc.id), eq(documents.userId, userId)))
          .limit(1)
      )[0];

      if (existing && doc.clientMutationId && existing.lastMutationId === doc.clientMutationId) {
        return { kind: 'synced', ack: toSyncAck(existing) };
      }

      if (existing && existing.deletedAt !== null) {
        return {
          kind: 'rejected',
          rejected: {
            id: doc.id,
            reason: 'DOCUMENT_DELETED',
            message: `Document ${doc.id} is deleted; restore explicitly before editing`,
          },
        };
      }

      const deletedAt = doc.deleted ? now : null;

      if (doc.baseVersion === 0) {
        if (existing && !doc.forceOverwrite) {
          return {
            kind: 'conflict',
            conflict: {
              id: doc.id,
              reason: 'VERSION_MISMATCH',
              serverDoc: toCloudDocument(existing),
            },
          };
        }
        if (!existing) {
          const nextSeq = await allocateUserSyncSeq(tx, userId);
          const [inserted] = await tx
            .insert(documents)
            .values({
              id: doc.id,
              userId,
              kind: doc.kind,
              title: doc.title,
              contentMd: doc.contentMd,
              folderPath: doc.folderPath ?? null,
              tags: doc.tags,
              sourceUrl: doc.sourceUrl ?? null,
              author: doc.author ?? null,
              publishedAt: doc.publishedAt ?? null,
              clipRule: doc.clipRule ?? null,
              wordCount: doc.wordCount,
              assetHashes: doc.assetHashes,
              mediaManifest: doc.mediaManifest ?? [],
              previousSnapshot: null,
              version: 1,
              syncSeq: nextSeq,
              lastMutationId: doc.clientMutationId ?? null,
              createdAt: now,
              updatedAt: now,
              deletedAt,
            })
            .returning();
          if (!inserted) throw new Error(`Failed to insert document ${doc.id}`);
          return { kind: 'synced', ack: toSyncAck(inserted) };
        }
      }

      if (!existing) {
        return {
          kind: 'rejected',
          rejected: {
            id: doc.id,
            reason: 'INVALID_BASE_VERSION',
            message: `Document ${doc.id} not found for baseVersion ${doc.baseVersion}`,
          },
        };
      }

      const isStale = existing.version !== doc.baseVersion;
      if (isStale && !doc.forceOverwrite) {
        return {
          kind: 'conflict',
          conflict: {
            id: doc.id,
            reason: 'VERSION_MISMATCH',
            serverDoc: toCloudDocument(existing),
          },
        };
      }

      const nextSeq = await allocateUserSyncSeq(tx, userId);
      const nextFolderPath = doc.folderPath === undefined ? existing.folderPath : doc.folderPath;
      const nextSnapshot = isStale ? toBodySnapshot(existing, now) : existing.previousSnapshot;
      const [updated] = await tx
        .update(documents)
        .set({
          kind: doc.kind,
          title: doc.title,
          contentMd: doc.contentMd,
          folderPath: nextFolderPath,
          tags: doc.tags,
          sourceUrl: doc.sourceUrl ?? null,
          author: doc.author ?? null,
          publishedAt: doc.publishedAt ?? null,
          clipRule: doc.clipRule ?? null,
          wordCount: doc.wordCount,
          assetHashes: doc.assetHashes,
          mediaManifest: doc.mediaManifest ?? existing.mediaManifest,
          previousSnapshot: nextSnapshot,
          version: existing.version + 1,
          syncSeq: nextSeq,
          lastMutationId: doc.clientMutationId ?? null,
          updatedAt: now,
          deletedAt,
        })
        .where(and(eq(documents.id, doc.id), eq(documents.userId, userId)))
        .returning();

      if (!updated) throw new Error(`Failed to update document ${doc.id}`);
      return { kind: 'synced', ack: toSyncAck(updated) };
    });
  }

  async revokeDoc(
    userId: string,
    item: SyncRevokeItem,
    now = new Date(),
  ): Promise<SyncRevokeAck | null> {
    return this.db.transaction(async (tx) => {
      await lockUserRow(tx, userId);

      const existing = (
        await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, item.id), eq(documents.userId, userId)))
          .limit(1)
      )[0];

      if (!existing) {
        return { id: item.id, syncSeq: 0, deletedAt: now.toISOString() };
      }
      if (existing.deletedAt !== null) {
        return {
          id: existing.id,
          syncSeq: existing.syncSeq,
          deletedAt: existing.deletedAt.toISOString(),
        };
      }

      const nextSeq = await allocateUserSyncSeq(tx, userId);
      const [row] = await tx
        .update(documents)
        .set({
          version: existing.version + 1,
          syncSeq: nextSeq,
          lastMutationId: null,
          updatedAt: now,
          deletedAt: now,
        })
        .where(and(eq(documents.id, item.id), eq(documents.userId, userId)))
        .returning();

      if (!row || !row.deletedAt) throw new Error(`Failed to revoke document ${item.id}`);
      return { id: row.id, syncSeq: row.syncSeq, deletedAt: row.deletedAt.toISOString() };
    });
  }

  async pullSince(userId: string, cursor: number, limit: number): Promise<SyncPullResponse> {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = await this.db
      .select()
      .from(documents)
      .where(and(eq(documents.userId, userId), gt(documents.syncSeq, cursor)))
      .orderBy(asc(documents.syncSeq))
      .limit(safeLimit + 1);

    const hasMore = rows.length > safeLimit;
    const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    return {
      docs: pageRows.map(toCloudDocument),
      nextCursor: lastRow ? lastRow.syncSeq : cursor,
      hasMore,
    };
  }

  patchMetadata(
    userId: string,
    docId: string,
    patch: PatchDocumentMetadataRequest,
    now = new Date(),
  ): Promise<SyncPushAck> {
    return patchDocumentMetadataTx(this.db, userId, docId, patch, now);
  }

  patchMediaByIds(
    userId: string,
    docId: string,
    items: readonly DocumentMediaItemPatch[],
    now = new Date(),
  ): Promise<SyncPushAck> {
    return patchDocumentMediaTx(this.db, userId, docId, items, now);
  }

  restoreDocuments(
    userId: string,
    ids: readonly string[],
    now = new Date(),
  ): Promise<RestoreDocumentsResponse> {
    return restoreDocumentsTx(this.db, userId, ids, now);
  }

  rollbackSnapshot(userId: string, docId: string, now = new Date()): Promise<SyncPushAck> {
    return rollbackDocumentSnapshotTx(this.db, userId, docId, now);
  }
}
