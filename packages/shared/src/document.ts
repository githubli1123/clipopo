import { z } from 'zod';
import { MediaAssetSchema } from './clip.js';
import { FolderPathSchema } from './folder-path.js';
import { BlobHashHexSchema, type BlobHashHex } from './primitives.js';

export { BlobHashHexSchema, type BlobHashHex };

export const SYNC_PUSH_MAX_DOCS = 100;
export const SYNC_PUSH_MAX_REVOKES = 100;
export const BLOB_CHECK_MAX_HASHES = 200;
export const RECYCLE_BIN_RETENTION_DAYS = 30;

export function recycleBinExpiresAt(deletedAt: string | null): string | null {
  if (deletedAt === null) return null;
  return new Date(Date.parse(deletedAt) + RECYCLE_BIN_RETENTION_DAYS * 86_400_000).toISOString();
}

export const DocumentWriteStampSchema = z.object({
  version: z.int().positive(),
  syncSeq: z.int().nonnegative(),
  updatedAt: z.iso.datetime({ offset: true }),
});

export type DocumentWriteStamp = z.infer<typeof DocumentWriteStampSchema>;

// Compare commits for the same user's document. Timestamps can coincide.
export function isNewerDocumentWrite(
  incoming: DocumentWriteStamp,
  current: DocumentWriteStamp,
): boolean {
  return incoming.syncSeq > current.syncSeq;
}

export const DocumentKindSchema = z.enum(['article_clip', 'note', 'video_note']);

export type DocumentKind = z.infer<typeof DocumentKindSchema>;

export const CloudDocumentSchema = z.object({
  ...DocumentWriteStampSchema.shape,
  id: z.string().min(1).max(128),
  userId: z.string().min(1).max(128),
  kind: DocumentKindSchema,
  title: z.string().min(1).max(500),
  contentMd: z.string().max(5_000_000),
  folderPath: FolderPathSchema.nullish(),
  tags: z.array(z.string().min(1).max(64)).max(50),
  sourceUrl: z.string().nullable(),
  author: z.string().nullable(),
  publishedAt: z.string().nullable(),
  clipRule: z.string().nullable(),
  wordCount: z.number().int().nonnegative(),
  assetHashes: z.array(BlobHashHexSchema),
  mediaManifest: z.array(MediaAssetSchema).optional(),
  createdAt: z.string().min(1),
  deletedAt: z.iso.datetime({ offset: true }).nullable(),
});

export type CloudDocument = z.infer<typeof CloudDocumentSchema>;

export const SyncPushDocSchema = z.object({
  id: z.string().min(1).max(128),
  kind: DocumentKindSchema,
  title: z.string().min(1).max(500),
  contentMd: z.string().max(5_000_000),
  folderPath: FolderPathSchema.nullish(),
  tags: z.array(z.string().min(1).max(64)).max(50),
  sourceUrl: z.string().nullable().optional(),
  author: z.string().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  clipRule: z.string().nullable().optional(),
  wordCount: z.number().int().nonnegative(),
  assetHashes: z.array(BlobHashHexSchema),
  mediaManifest: z.array(MediaAssetSchema).optional(),
  baseVersion: z.number().int().nonnegative(),
  deleted: z.boolean().default(false),
  clientMutationId: z.string().min(1).max(128).optional(),
});

export type SyncPushDoc = z.infer<typeof SyncPushDocSchema>;

export const SyncRevokeItemSchema = z.object({
  id: z.string().min(1).max(128),
  baseVersion: z.number().int().positive(),
});

export type SyncRevokeItem = z.infer<typeof SyncRevokeItemSchema>;

export const SyncPushRequestSchema = z.object({
  deviceId: z.string().min(1).max(128).optional(),
  docs: z.array(SyncPushDocSchema).max(SYNC_PUSH_MAX_DOCS).default([]),
  revokes: z.array(SyncRevokeItemSchema).max(SYNC_PUSH_MAX_REVOKES).default([]),
});

export type SyncPushRequest = z.infer<typeof SyncPushRequestSchema>;

export const SyncPushAckSchema = z.object({
  ...DocumentWriteStampSchema.shape,
  id: z.string().min(1),
});

export type SyncPushAck = z.infer<typeof SyncPushAckSchema>;

export const SyncConflictSchema = z.object({
  id: z.string().min(1),
  reason: z.literal('VERSION_MISMATCH'),
  serverDoc: CloudDocumentSchema,
});

export type SyncConflict = z.infer<typeof SyncConflictSchema>;

export const SyncRevokeAckSchema = z.object({
  id: z.string().min(1),
  syncSeq: z.number().int().nonnegative(),
  deletedAt: z.string().min(1),
});

export type SyncRevokeAck = z.infer<typeof SyncRevokeAckSchema>;

export const SyncRejectedReasonSchema = z.enum(['INVALID_BASE_VERSION', 'INTERNAL_ERROR']);

export type SyncRejectedReason = z.infer<typeof SyncRejectedReasonSchema>;

export const SyncRejectedSchema = z.object({
  id: z.string().min(1),
  reason: SyncRejectedReasonSchema,
  message: z.string().min(1),
});

export type SyncRejected = z.infer<typeof SyncRejectedSchema>;

export const SyncPushResponseSchema = z.object({
  synced: z.array(SyncPushAckSchema),
  conflicts: z.array(SyncConflictSchema),
  revoked: z.array(SyncRevokeAckSchema),
  rejected: z.array(SyncRejectedSchema).default([]),
});

export type SyncPushResponse = z.infer<typeof SyncPushResponseSchema>;

export const SyncPullResponseSchema = z.object({
  docs: z.array(CloudDocumentSchema),
  nextCursor: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});

export type SyncPullResponse = z.infer<typeof SyncPullResponseSchema>;

export const BlobCheckRequestSchema = z.object({
  hashes: z.array(BlobHashHexSchema).max(BLOB_CHECK_MAX_HASHES),
});

export type BlobCheckRequest = z.infer<typeof BlobCheckRequestSchema>;

export const BlobCheckResponseSchema = z.object({
  existing: z.array(BlobHashHexSchema),
  missing: z.array(BlobHashHexSchema),
});

export type BlobCheckResponse = z.infer<typeof BlobCheckResponseSchema>;
