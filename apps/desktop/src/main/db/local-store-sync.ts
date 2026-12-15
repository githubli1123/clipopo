import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  DocumentKindSchema,
  type CloudDocument,
  type DocumentKind,
  type SyncPolicy,
  type SyncStatus,
} from '@clipopo/shared';
import { parseMediaManifestJson } from './blob-refs.js';
import { asNullableString, asNumber, asString, asStringArray } from './local-store-kv.js';
import type { LocalDocument } from './types.js';

export function toDocumentKind(raw: string): DocumentKind {
  const parsed = DocumentKindSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'article_clip';
}

export function toSyncPolicy(raw: string): SyncPolicy {
  if (raw === 'local_only' || raw === 'cloud_sync' || raw === 'inherit') {
    return raw;
  }
  return 'inherit';
}

export function toSyncStatus(raw: string): SyncStatus {
  switch (raw) {
    case 'local':
    case 'pending_upload':
    case 'synced':
    case 'conflict':
    case 'pending_cloud_revoke':
    case 'deleted':
      return raw;
    default:
      return 'local';
  }
}

export function mapDocumentRow(row: Record<string, SQLOutputValue>): LocalDocument {
  return {
    id: asString(row['id']),
    ownerUserId: asNullableString(row['owner_user_id']),
    kind: toDocumentKind(asString(row['kind'])),
    title: asString(row['title']),
    contentMd: asString(row['content_md']),
    tags: asStringArray(row['tags_json']),
    sourceUrl: asNullableString(row['source_url']),
    author: asNullableString(row['author']),
    publishedAt: asNullableString(row['published_at']),
    clipRule: asNullableString(row['clip_rule']),
    wordCount: asNumber(row['word_count']),
    assetHashes: asStringArray(row['asset_hashes_json']),
    mediaManifest: parseMediaManifestJson(row['media_manifest_json']),
    syncPolicy: toSyncPolicy(asString(row['sync_policy'], 'inherit')),
    syncStatus: toSyncStatus(asString(row['sync_status'], 'local')),
    baseVersion: asNumber(row['base_version']),
    localRev: asNumber(row['local_rev'], 1),
    conflictOf: asNullableString(row['conflict_of']),
    createdAt: asString(row['created_at']),
    updatedAt: asString(row['updated_at']),
    deletedAt: asNullableString(row['deleted_at']),
  };
}

export class LocalStoreSyncOps {
  constructor(private readonly db: DatabaseSync) {}

  private getById(id: string): LocalDocument | null {
    const row = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
    return row ? mapDocumentRow(row) : null;
  }

  getPendingUploadDocs(ownerUserId: string | null): LocalDocument[] {
    if (ownerUserId === null) {
      return this.db
        .prepare(
          "SELECT * FROM documents WHERE owner_user_id IS NULL AND sync_status = 'pending_upload' ORDER BY updated_at ASC",
        )
        .all()
        .map(mapDocumentRow);
    }
    return this.db
      .prepare(
        "SELECT * FROM documents WHERE owner_user_id = ? AND sync_status = 'pending_upload' ORDER BY updated_at ASC",
      )
      .all(ownerUserId)
      .map(mapDocumentRow);
  }

  getPendingRevokeDocs(ownerUserId: string | null): LocalDocument[] {
    if (ownerUserId === null) {
      return this.db
        .prepare(
          "SELECT * FROM documents WHERE owner_user_id IS NULL AND sync_status = 'pending_cloud_revoke' AND base_version > 0 ORDER BY updated_at ASC",
        )
        .all()
        .map(mapDocumentRow);
    }
    return this.db
      .prepare(
        "SELECT * FROM documents WHERE owner_user_id = ? AND sync_status = 'pending_cloud_revoke' AND base_version > 0 ORDER BY updated_at ASC",
      )
      .all(ownerUserId)
      .map(mapDocumentRow);
  }

  markDocSynced(
    id: string,
    version: number,
    updatedAt: string,
    expectedLocalRev?: number,
  ): boolean {
    const existing = this.getById(id);
    if (!existing) {
      return true;
    }

    if (expectedLocalRev !== undefined && existing.localRev !== expectedLocalRev) {
      this.db.prepare('UPDATE documents SET base_version = ? WHERE id = ?').run(version, id);
      return false;
    }

    const status: SyncStatus = existing.deletedAt !== null ? 'deleted' : 'synced';
    this.db
      .prepare(
        'UPDATE documents SET base_version = ?, sync_status = ?, updated_at = ? WHERE id = ?',
      )
      .run(version, status, updatedAt, id);
    return true;
  }

  markDocRevoked(id: string, expectedLocalRev?: number): boolean {
    const existing = this.getById(id);
    if (!existing) {
      return true;
    }

    if (
      existing.syncStatus !== 'pending_cloud_revoke' ||
      (expectedLocalRev !== undefined && existing.localRev !== expectedLocalRev)
    ) {
      this.db.prepare('UPDATE documents SET base_version = 0 WHERE id = ?').run(id);
      return false;
    }

    this.db
      .prepare(
        "UPDATE documents SET base_version = 0, sync_status = 'local', updated_at = ? WHERE id = ?",
      )
      .run(new Date().toISOString(), id);
    return true;
  }

  recordConflictCopy(
    localDoc: LocalDocument,
    serverDoc: CloudDocument,
  ): { readonly conflictDoc: LocalDocument; readonly updatedDoc: LocalDocument } {
    const conflictId = randomUUID();
    const now = new Date().toISOString();
    const ownerId = localDoc.ownerUserId ?? serverDoc.userId;
    this.db
      .prepare(
        `INSERT INTO documents (
          id, owner_user_id, kind, title, content_md, tags_json, source_url, author, published_at,
          clip_rule, word_count, asset_hashes_json, media_manifest_json, sync_policy, sync_status,
          base_version, local_rev, conflict_of, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local_only', 'conflict', 0, 1, ?, ?, ?, NULL)`,
      )
      .run(
        conflictId,
        ownerId,
        localDoc.kind,
        localDoc.title,
        localDoc.contentMd,
        JSON.stringify(localDoc.tags),
        localDoc.sourceUrl,
        localDoc.author,
        localDoc.publishedAt,
        localDoc.clipRule,
        localDoc.wordCount,
        JSON.stringify(localDoc.assetHashes),
        JSON.stringify(localDoc.mediaManifest),
        localDoc.id,
        now,
        now,
      );

    this.overwriteWithRemote(serverDoc, ownerId);
    const conflictDoc = this.getById(conflictId);
    const updatedDoc = this.getById(serverDoc.id);
    if (!conflictDoc || !updatedDoc) {
      throw new Error('Failed to persist conflict copy');
    }
    return { conflictDoc, updatedDoc };
  }

  applyRemoteDocument(
    remote: CloudDocument,
    ownerUserId?: string,
  ): {
    readonly doc: LocalDocument;
    readonly conflictDoc?: LocalDocument;
  } {
    const resolvedOwner = ownerUserId ?? remote.userId;
    const existing = this.getById(remote.id);
    if (!existing) {
      this.insertRemoteDocument(remote, resolvedOwner);
      const inserted = this.getById(remote.id);
      if (!inserted) {
        throw new Error(`Failed to insert remote doc ${remote.id}`);
      }
      return { doc: inserted };
    }

    if (existing.ownerUserId !== null && existing.ownerUserId !== resolvedOwner) {
      return { doc: existing };
    }

    if (existing.syncStatus === 'pending_upload') {
      if (existing.baseVersion < remote.version) {
        const result = this.recordConflictCopy(existing, remote);
        return { doc: result.updatedDoc, conflictDoc: result.conflictDoc };
      }
      return { doc: existing };
    }

    if (existing.syncStatus === 'pending_cloud_revoke') {
      if (remote.deletedAt !== null) {
        this.markDocRevoked(existing.id);
      }
      const kept = this.getById(existing.id);
      if (!kept) {
        throw new Error(`Missing local doc ${existing.id}`);
      }
      return { doc: kept };
    }

    if (
      existing.syncPolicy === 'local_only' ||
      (existing.syncStatus === 'local' && existing.baseVersion === 0 && remote.deletedAt !== null)
    ) {
      return { doc: existing };
    }

    this.overwriteWithRemote(remote, resolvedOwner);
    const updated = this.getById(remote.id);
    if (!updated) {
      throw new Error(`Failed to update remote doc ${remote.id}`);
    }
    return { doc: updated };
  }

  private insertRemoteDocument(remote: CloudDocument, ownerUserId: string): void {
    const syncStatus: SyncStatus = remote.deletedAt !== null ? 'deleted' : 'synced';
    this.db
      .prepare(
        `INSERT INTO documents (
          id, owner_user_id, kind, title, content_md, tags_json, source_url, author, published_at,
          clip_rule, word_count, asset_hashes_json, media_manifest_json, sync_policy, sync_status,
          base_version, local_rev, conflict_of, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'cloud_sync', ?, ?, 1, NULL, ?, ?, ?)`,
      )
      .run(
        remote.id,
        ownerUserId,
        remote.kind,
        remote.title,
        remote.contentMd,
        JSON.stringify(remote.tags),
        remote.sourceUrl,
        remote.author,
        remote.publishedAt,
        remote.clipRule,
        remote.wordCount,
        JSON.stringify(remote.assetHashes),
        JSON.stringify(remote.mediaManifest ?? []),
        syncStatus,
        remote.version,
        remote.createdAt,
        remote.updatedAt,
        remote.deletedAt,
      );
  }

  private overwriteWithRemote(remote: CloudDocument, ownerUserId: string): void {
    const syncStatus: SyncStatus = remote.deletedAt !== null ? 'deleted' : 'synced';
    this.db
      .prepare(
        `UPDATE documents
         SET owner_user_id = ?, kind = ?, title = ?, content_md = ?, tags_json = ?,
             source_url = ?, author = ?, published_at = ?, clip_rule = ?, word_count = ?,
             asset_hashes_json = ?, media_manifest_json = ?, sync_policy = 'cloud_sync', sync_status = ?,
             base_version = ?, local_rev = local_rev + 1, updated_at = ?, deleted_at = ?
         WHERE id = ?`,
      )
      .run(
        ownerUserId,
        remote.kind,
        remote.title,
        remote.contentMd,
        JSON.stringify(remote.tags),
        remote.sourceUrl,
        remote.author,
        remote.publishedAt,
        remote.clipRule,
        remote.wordCount,
        JSON.stringify(remote.assetHashes),
        JSON.stringify(remote.mediaManifest ?? []),
        syncStatus,
        remote.version,
        remote.updatedAt,
        remote.deletedAt,
        remote.id,
      );
  }
}
