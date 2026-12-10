import { and, asc, eq, gt, sql } from 'drizzle-orm';
import {
  DocumentKindSchema,
  type CloudDocument,
  type DocumentKind,
  type SyncConflict,
  type SyncPullResponse,
  type SyncPushAck,
  type SyncPushDoc,
  type SyncRevokeAck,
  type SyncRevokeItem,
} from '@clipopo/shared';
import type { ServerDb } from '../db/client.js';
import { documents } from '../db/schema.js';
import type { DocumentRepository } from './types.js';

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
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

export class PgDocumentRepository implements DocumentRepository {
  constructor(private readonly db: ServerDb) {}

  async pushDoc(
    userId: string,
    doc: SyncPushDoc,
  ): Promise<
    | { readonly kind: 'synced'; readonly ack: SyncPushAck }
    | { readonly kind: 'conflict'; readonly conflict: SyncConflict }
  > {
    const now = new Date();
    const deletedAt = doc.deleted ? now : null;

    if (doc.baseVersion === 0) {
      const inserted = await this.db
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
          version: 1,
          createdAt: now,
          updatedAt: now,
          deletedAt,
        })
        .onConflictDoNothing({ target: [documents.userId, documents.id] })
        .returning();

      if (inserted[0]) {
        const row = inserted[0];
        return {
          kind: 'synced',
          ack: {
            id: row.id,
            version: row.version,
            syncSeq: row.syncSeq,
            updatedAt: row.updatedAt.toISOString(),
          },
        };
      }
    }

    const updated = await this.db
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
        version: doc.baseVersion + 1,
        syncSeq: sql`nextval(pg_get_serial_sequence('documents', 'sync_seq'))`,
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

    if (updated[0]) {
      const row = updated[0];
      return {
        kind: 'synced',
        ack: {
          id: row.id,
          version: row.version,
          syncSeq: row.syncSeq,
          updatedAt: row.updatedAt.toISOString(),
        },
      };
    }

    const existing = await this.db
      .select()
      .from(documents)
      .where(and(eq(documents.id, doc.id), eq(documents.userId, userId)))
      .limit(1);

    const serverRow = existing[0];
    if (!serverRow) {
      throw new Error(`Document ownership conflict or invalid baseVersion for ${doc.id}`);
    }

    return {
      kind: 'conflict',
      conflict: {
        id: doc.id,
        reason: 'VERSION_MISMATCH',
        serverDoc: toCloudDocument(serverRow),
      },
    };
  }

  async revokeDoc(userId: string, item: SyncRevokeItem): Promise<SyncRevokeAck | null> {
    const existingRows = await this.db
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
    const updated = await this.db
      .update(documents)
      .set({
        version: existing.version + 1,
        syncSeq: sql`nextval(pg_get_serial_sequence('documents', 'sync_seq'))`,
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
