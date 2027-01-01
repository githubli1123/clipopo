import {
  collectDocumentAssetHashes,
  DocumentKindSchema,
  MAX_CLOUD_BLOB_BYTES,
  type CloudDocument,
  type DocumentBodySnapshot,
  type DocumentKind,
  type DocumentMediaItemPatch,
  type MediaAsset,
  type SyncPushAck,
} from '@clipopo/shared';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { blobs, type documents, users } from '../db/schema.js';

export type DbTransaction = Parameters<Parameters<ServerDb['transaction']>[0]>[0];
export type DocumentRow = typeof documents.$inferSelect;

export function isEmptyRestrictedStub(doc: DocumentRow, canonicalUrl: string): boolean {
  return (
    doc.kind === 'article_clip' &&
    doc.clipRule === 'restricted_stub' &&
    doc.sourceUrl === canonicalUrl &&
    doc.wordCount === 0 &&
    doc.mediaManifest.length === 0 &&
    doc.assetHashes.length === 0
  );
}

export function toDocumentKind(raw: string): DocumentKind {
  const parsed = DocumentKindSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'article_clip';
}

export function toCloudDocument(row: DocumentRow): CloudDocument {
  return {
    id: row.id,
    userId: row.userId,
    kind: toDocumentKind(row.kind),
    title: row.title,
    contentMd: row.contentMd,
    folderPath: row.folderPath,
    tags: row.tags,
    sourceUrl: row.sourceUrl,
    author: row.author,
    publishedAt: row.publishedAt,
    clipRule: row.clipRule,
    wordCount: row.wordCount,
    assetHashes: row.assetHashes,
    mediaManifest: row.mediaManifest ?? [],
    hasPreviousSnapshot: row.previousSnapshot !== null,
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

export function toSyncAck(row: DocumentRow): SyncPushAck {
  return {
    id: row.id,
    version: row.version,
    syncSeq: row.syncSeq,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toBodySnapshot(row: DocumentRow, savedAt: Date): DocumentBodySnapshot {
  return {
    title: row.title,
    contentMd: row.contentMd,
    wordCount: row.wordCount,
    mediaManifest: row.mediaManifest ?? [],
    assetHashes: row.assetHashes ?? [],
    version: row.version,
    savedAt: savedAt.toISOString(),
  };
}

export async function lockUserRow(tx: DbTransaction, userId: string): Promise<void> {
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for('update');
  if (!rows[0]) {
    throw new Error(`User ${userId} not found during operation`);
  }
}

export async function allocateUserSyncSeq(tx: DbTransaction, userId: string): Promise<number> {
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

export async function findVerifiedCloudBlobHashes(
  tx: DbTransaction,
  userId: string,
  candidateHashes: readonly string[],
): Promise<Set<string>> {
  const normalized = [...new Set(candidateHashes.map((h) => h.toLowerCase()))];
  if (normalized.length === 0) {
    return new Set();
  }
  const rows = await tx
    .select({ hash: blobs.hash })
    .from(blobs)
    .where(
      and(
        eq(blobs.userId, userId),
        inArray(blobs.hash, normalized),
        lte(blobs.byteSize, MAX_CLOUD_BLOB_BYTES),
      ),
    );
  return new Set(rows.map((r) => r.hash.toLowerCase()));
}

export function mergeMediaItemWithCloudVerification(
  current: MediaAsset,
  patch: DocumentMediaItemPatch,
  verifiedCloudHashes: ReadonlySet<string>,
): MediaAsset {
  const next: MediaAsset = { ...current };

  if (patch.title !== undefined) next.title = patch.title;
  if (patch.posterUrl !== undefined) next.posterUrl = patch.posterUrl;
  if (patch.mimeType !== undefined) next.mimeType = patch.mimeType;
  if (patch.durationSec !== undefined) next.durationSec = patch.durationSec;
  if (patch.width !== undefined) next.width = patch.width;
  if (patch.height !== undefined) next.height = patch.height;

  if (patch.posterBlobHash !== undefined) {
    const h = patch.posterBlobHash?.toLowerCase() ?? null;
    next.posterBlobHash = h && verifiedCloudHashes.has(h) ? h : null;
  }
  if (patch.motionBlobHash !== undefined) {
    const h = patch.motionBlobHash?.toLowerCase() ?? null;
    next.motionBlobHash = h && verifiedCloudHashes.has(h) ? h : null;
  }

  // ADR-0013 Decision 3: Server mediaManifest marks cloud-stored only when <=25 MiB blob exists in cloud blobs.
  if (patch.blobHash !== undefined) {
    const h = patch.blobHash?.toLowerCase() ?? null;
    if (h && verifiedCloudHashes.has(h)) {
      next.blobHash = h;
      next.status = 'local';
      if (current.kind === 'video' || current.kind === 'embed') {
        next.archiveState = patch.archiveState === 'failed' ? 'failed' : 'archived';
      }
    } else {
      next.blobHash = null;
      if (current.kind === 'video' || current.kind === 'embed' || current.kind === 'audio') {
        next.status = patch.status === 'failed' ? 'failed' : 'remote_only';
        next.archiveState =
          patch.archiveState === 'failed' || patch.status === 'failed'
            ? 'failed'
            : patch.archiveState === 'archived'
              ? 'metadata_only'
              : (patch.archiveState ?? 'metadata_only');
      } else {
        next.status =
          patch.status === 'failed'
            ? 'failed'
            : patch.status === 'remote_only'
              ? 'remote_only'
              : 'pending';
      }
    }
  } else {
    if (patch.status !== undefined) {
      if (patch.status === 'local' && (!next.blobHash || !verifiedCloudHashes.has(next.blobHash))) {
        next.status =
          current.kind === 'video' || current.kind === 'embed' || current.kind === 'audio'
            ? 'remote_only'
            : 'pending';
      } else {
        next.status = patch.status;
      }
    }
    if (patch.archiveState !== undefined) {
      if (
        patch.archiveState === 'archived' &&
        (!next.blobHash || !verifiedCloudHashes.has(next.blobHash))
      ) {
        next.archiveState = 'metadata_only';
      } else {
        next.archiveState = patch.archiveState;
      }
    }
  }

  if (current.kind === 'live_photo') {
    if (patch.archiveState === 'failed') next.archiveState = 'failed';
    if (patch.archiveState === 'archived' || next.archiveState === 'archived') {
      const complete =
        next.blobHash &&
        verifiedCloudHashes.has(next.blobHash.toLowerCase()) &&
        next.motionBlobHash &&
        verifiedCloudHashes.has(next.motionBlobHash.toLowerCase());
      next.archiveState = complete ? 'archived' : 'failed';
    }
  }
  return next;
}

export function collectVerifiedDocumentHashes(
  existingHashes: readonly string[],
  contentMd: string,
  manifest: readonly MediaAsset[],
): string[] {
  return collectDocumentAssetHashes(existingHashes, contentMd, manifest);
}
