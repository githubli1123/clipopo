import { and, asc, eq, gt, sql } from 'drizzle-orm';
import {
  DocumentKindSchema,
  type CloudDocument,
  type DocumentKind,
  type SyncConflict,
  type SyncPullResponse,
  type SyncPushAck,
  type SyncPushDoc,
  type SyncRejected,
  type SyncRevokeAck,
  type SyncRevokeItem,
} from '@clipopo/shared';
import type { ServerDb } from '../db/client.js';
import { documents, users } from '../db/schema.js';
import type { DocumentRepository } from './types.js';

type DbTransaction = Parameters<Parameters<ServerDb['transaction']>[0]>[0];

function toDocumentKind(raw: string): DocumentKind {
  const parsed = DocumentKindSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'article_clip';
}

function toCloudDocument(row: typeof documents.$inferSelect): CloudDocument {
  return {
    id: row.id,
    userId: row.userId,
    kind: toDocumentKind(row.kind),
    title: row.title,
    contentMd: row.contentMd,
    tags: row.tags,
    sourceUrl: row.sourceUrl,
    author: row.author,
    publishedAt: row.publishedAt,
    clipRule: row.clipRule,
    wordCount: row.wordCount,
    assetHashes: row.assetHashes,
    mediaManifest: row.mediaManifest ?? [],
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

function toSyncAck(row: typeof documents.$inferSelect): SyncPushAck {
  return {
    id: row.id,
    version: row.version,
    syncSeq: row.syncSeq,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function lockUserRow(tx: DbTransaction, userId: string): Promise<void> {
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for('update');
  if (!rows[0]) {
    throw new Error(`User ${userId} not found during sync operation`);
  }
}

async function allocateUserSyncSeq(tx: DbTransaction, userId: string): Promise<number> {
  const [row] = await tx
    .update(users)
    .set({ syncSeq: sql`${users.syncSeq} + 1` })
    .where(eq(users.id, userId))
    .returning({ syncSeq: users.syncSeq });
  if (!row) {
    throw new Error(`User ${userId} not found while allocating sync_seq`);
  }
  return row.syncSeq;
}

export class PgDocumentRepository implements DocumentRepository {
  constructor(private readonly db: ServerDb) {}

  async pushDoc(
    userId: string,
    doc: SyncPushDoc,
  ): Promise<
    | { readonly kind: 'synced'; readonly ack: SyncPushAck }
    | { readonly kind: 'conflict'; readonly conflict: SyncConflict }
    | { readonly kind: 'rejected'; readonly rejected: SyncRejected }
  > {
    return this.db.transaction(async (tx) => {
      await lockUserRow(tx, userId);

      const existingRows = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, doc.id), eq(documents.userId, userId)))
        .limit(1);
      const existing = existingRows[0];

      if (existing && doc.clientMutationId && existing.lastMutationId === doc.clientMutationId) {
        return { kind: 'synced', ack: toSyncAck(existing) };
      }

      const now = new Date();
      const deletedAt = doc.deleted ? now : null;

      if (doc.baseVersion === 0) {
        if (existing) {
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
        const [inserted] = await tx
          .insert(documents)
          .values({
            id: doc.id,
            userId,
            kind: doc.kind,
            title: doc.title,
            contentMd: doc.contentMd,
            tags: doc.tags,
            sourceUrl: doc.sourceUrl ?? null,
            author: doc.author ?? null,
            publishedAt: doc.publishedAt ?? null,
            clipRule: doc.clipRule ?? null,
            wordCount: doc.wordCount,
            assetHashes: doc.assetHashes,
            mediaManifest: doc.mediaManifest ?? [],
            version: 1,
            syncSeq: nextSeq,
            lastMutationId: doc.clientMutationId ?? null,
            createdAt: now,
            updatedAt: now,
            deletedAt,
          })
          .returning();
        if (!inserted) {
          throw new Error(`Failed to insert document ${doc.id}`);
        }
        return { kind: 'synced', ack: toSyncAck(inserted) };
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

      if (existing.version !== doc.baseVersion) {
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
      const [updated] = await tx
        .update(documents)
        .set({
          kind: doc.kind,
          title: doc.title,
          contentMd: doc.contentMd,
          tags: doc.tags,
          sourceUrl: doc.sourceUrl ?? null,
          author: doc.author ?? null,
          publishedAt: doc.publishedAt ?? null,
          clipRule: doc.clipRule ?? null,
          wordCount: doc.wordCount,
          assetHashes: doc.assetHashes,
          mediaManifest: doc.mediaManifest ?? [],
          version: doc.baseVersion + 1,
          syncSeq: nextSeq,
          lastMutationId: doc.clientMutationId ?? null,
          updatedAt: now,
          deletedAt,
        })
        .where(
          and(
            eq(documents.id, doc.id),
            eq(documents.userId, userId),
            eq(documents.version, doc.baseVersion),
          ),
        )
        .returning();

      if (!updated) {
        throw new Error(`Failed to update document ${doc.id}`);
      }
      return { kind: 'synced', ack: toSyncAck(updated) };
    });
  }

  async revokeDoc(userId: string, item: SyncRevokeItem): Promise<SyncRevokeAck | null> {
    return this.db.transaction(async (tx) => {
      await lockUserRow(tx, userId);

      const existingRows = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, item.id), eq(documents.userId, userId)))
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        return {
          id: item.id,
          syncSeq: 0,
          deletedAt: new Date().toISOString(),
        };
      }

      if (existing.deletedAt !== null) {
        return {
          id: existing.id,
          syncSeq: existing.syncSeq,
          deletedAt: existing.deletedAt.toISOString(),
        };
      }

      const now = new Date();
      const nextSeq = await allocateUserSyncSeq(tx, userId);
      const updated = await tx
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

      const row = updated[0];
      if (!row || !row.deletedAt) {
        return null;
      }

      return {
        id: row.id,
        syncSeq: row.syncSeq,
        deletedAt: row.deletedAt.toISOString(),
      };
    });
  }

  async pullSince(userId: string, cursor: number, limit: number): Promise<SyncPullResponse> {
    const rows = await this.db
      .select()
      .from(documents)
      .where(and(eq(documents.userId, userId), gt(documents.syncSeq, cursor)))
      .orderBy(asc(documents.syncSeq))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const last = sliced[sliced.length - 1];
    const nextCursor = last ? last.syncSeq : cursor;

    return {
      docs: sliced.map(toCloudDocument),
      nextCursor,
      hasMore,
    };
  }
}
