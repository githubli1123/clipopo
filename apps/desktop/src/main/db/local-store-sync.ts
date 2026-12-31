import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { DocumentKindSchema, type CloudDocument, type DocumentKind } from '@clipopo/shared';
import { parseMediaManifestJson } from './blob-refs.js';
import { asNullableString, asNumber, asString, asStringArray } from './local-store-kv.js';
import type { LocalDocument } from './types.js';

export function toDocumentKind(raw: string): DocumentKind {
  const parsed = DocumentKindSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'article_clip';
}

export function mapDocumentRow(row: Record<string, SQLOutputValue>): LocalDocument {
  return {
    id: asString(row['id']),
    ownerUserId: asString(row['owner_user_id']),
    kind: toDocumentKind(asString(row['kind'])),
    title: asString(row['title']),
    contentMd: asString(row['content_md']),
    folderPath: asNullableString(row['folder_path']),
    tags: asStringArray(row['tags_json']),
    sourceUrl: asNullableString(row['source_url']),
    author: asNullableString(row['author']),
    publishedAt: asNullableString(row['published_at']),
    clipRule: asNullableString(row['clip_rule']),
    wordCount: asNumber(row['word_count']),
    assetHashes: asStringArray(row['asset_hashes_json']),
    mediaManifest: parseMediaManifestJson(row['media_manifest_json']),
    syncStatus: row['deleted_at'] === null ? 'synced' : 'deleted',
    baseVersion: asNumber(row['base_version']),
    syncSeq: asNumber(row['sync_seq']),
    hasPreviousSnapshot: row['has_previous_snapshot'] === 1,
    localRev: asNumber(row['local_rev'], 1),
    createdAt: asString(row['created_at']),
    updatedAt: asString(row['updated_at']),
    deletedAt: asNullableString(row['deleted_at']),
  };
}

export function applyRemoteDocumentInDb(
  db: DatabaseSync,
  workspace: string,
  remote: CloudDocument,
): boolean {
  const result = db
    .prepare(
      `INSERT INTO documents (
        cache_key, workspace, id, owner_user_id, kind, title, content_md, folder_path, tags_json,
        source_url, author, published_at, clip_rule, word_count, asset_hashes_json,
        media_manifest_json, base_version, sync_seq, has_previous_snapshot,
        created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace, id) DO UPDATE SET
        kind = excluded.kind, title = excluded.title, content_md = excluded.content_md,
        folder_path = excluded.folder_path, tags_json = excluded.tags_json,
        source_url = excluded.source_url, author = excluded.author, published_at = excluded.published_at,
        clip_rule = excluded.clip_rule, word_count = excluded.word_count,
        asset_hashes_json = excluded.asset_hashes_json, media_manifest_json = excluded.media_manifest_json,
        base_version = excluded.base_version,
        sync_seq = excluded.sync_seq, has_previous_snapshot = excluded.has_previous_snapshot,
        created_at = excluded.created_at, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
        local_rev = documents.local_rev + 1
      WHERE excluded.sync_seq > documents.sync_seq`,
    )
    .run(
      randomUUID(),
      workspace,
      remote.id,
      remote.userId,
      remote.kind,
      remote.title,
      remote.contentMd,
      remote.folderPath ?? null,
      JSON.stringify(remote.tags),
      remote.sourceUrl,
      remote.author,
      remote.publishedAt,
      remote.clipRule,
      remote.wordCount,
      JSON.stringify(remote.assetHashes),
      JSON.stringify(remote.mediaManifest ?? []),
      remote.version,
      remote.syncSeq,
      Number(remote.hasPreviousSnapshot ?? false),
      remote.createdAt,
      remote.updatedAt,
      remote.deletedAt,
    );
  return result.changes === 1;
}

export function getStoredDocument(
  db: DatabaseSync,
  workspace: string,
  id: string,
): LocalDocument | null {
  const row = db
    .prepare(`SELECT * FROM documents WHERE workspace = ? AND id = ?`)
    .get(workspace, id);
  return row ? mapDocumentRow(row) : null;
}
