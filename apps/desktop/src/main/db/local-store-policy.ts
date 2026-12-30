import type { DatabaseSync } from 'node:sqlite';
import {
  resolveEffectiveSyncPolicy,
  type EffectiveSyncPolicy,
  type SyncPolicy,
  type SyncStatus,
} from '@clipopo/shared';
import {
  extractBlobHashesFromMarkdown,
  extractBlobHashesFromMediaManifest,
  mergeDocumentAssetHashes,
  parseMediaManifestJson,
} from './blob-refs.js';
import { asString, asStringArray } from './local-store-kv.js';
import { mapDocumentRow, normalizeOptionalFolderPath } from './local-store-sync.js';
import type { LocalDocument, UpdateLocalDocumentPatch } from './types.js';

export function claimUnownedDocumentsInDb(
  db: DatabaseSync,
  userId: string,
  defaultPolicy: EffectiveSyncPolicy,
): number {
  const now = new Date().toISOString();
  const rows = db
    .prepare('SELECT * FROM documents WHERE owner_user_id IS NULL')
    .all()
    .map(mapDocumentRow);

  const stmt = db.prepare(
    'UPDATE documents SET owner_user_id = ?, sync_status = ?, updated_at = ? WHERE id = ?',
  );
  let claimed = 0;
  for (const doc of rows) {
    const effective = resolveEffectiveSyncPolicy(doc.syncPolicy, defaultPolicy);
    const nextStatus: SyncStatus =
      doc.deletedAt === null && effective === 'cloud_sync' && doc.syncStatus === 'local'
        ? 'pending_upload'
        : doc.syncStatus;
    stmt.run(userId, nextStatus, now, doc.id);
    claimed++;
  }
  return claimed;
}

export function reconcileInheritSyncPoliciesInDb(
  db: DatabaseSync,
  ownerId: string | null,
  policy: EffectiveSyncPolicy,
): number {
  const candidates = (
    ownerId === null
      ? db
          .prepare(
            "SELECT * FROM documents WHERE owner_user_id IS NULL AND sync_policy = 'inherit' AND deleted_at IS NULL AND sync_status != 'conflict'",
          )
          .all()
      : db
          .prepare(
            "SELECT * FROM documents WHERE owner_user_id = ? AND sync_policy = 'inherit' AND deleted_at IS NULL AND sync_status != 'conflict'",
          )
          .all(ownerId)
  ).map(mapDocumentRow);

  const now = new Date().toISOString();
  const updateStmt = db.prepare(
    'UPDATE documents SET sync_status = ?, local_rev = local_rev + 1, updated_at = ? WHERE id = ?',
  );
  let updatedCount = 0;

  for (const doc of candidates) {
    let nextStatus: SyncStatus | null = null;
    if (policy === 'cloud_sync' && doc.syncStatus === 'local') {
      nextStatus = 'pending_upload';
    } else if (policy === 'local_only') {
      if (doc.baseVersion > 0 && doc.syncStatus !== 'pending_cloud_revoke') {
        nextStatus = 'pending_cloud_revoke';
      } else if (doc.baseVersion === 0 && doc.syncStatus === 'pending_upload') {
        nextStatus = 'local';
      }
    }
    if (nextStatus !== null) {
      updateStmt.run(nextStatus, now, doc.id);
      updatedCount++;
    }
  }
  return updatedCount;
}

export function isBlobReferencedByCloudSyncDocInDb(
  db: DatabaseSync,
  ownerId: string | null,
  defaultPolicy: EffectiveSyncPolicy,
  hash: string,
): boolean {
  if (ownerId === null) {
    return false;
  }
  const target = hash.toLowerCase();
  const rows = db
    .prepare(
      "SELECT sync_policy, asset_hashes_json, content_md, media_manifest_json FROM documents WHERE owner_user_id = ? AND deleted_at IS NULL AND sync_status != 'conflict'",
    )
    .all(ownerId);

  for (const row of rows) {
    const policy = resolveEffectiveSyncPolicy(
      asString(row['sync_policy']) as SyncPolicy,
      defaultPolicy,
    );
    if (policy !== 'cloud_sync') {
      continue;
    }
    const hasAsset = asStringArray(row['asset_hashes_json']).some(
      (item) => item.toLowerCase() === target,
    );
    if (hasAsset) {
      return true;
    }
    if (extractBlobHashesFromMarkdown(asString(row['content_md'])).includes(target)) {
      return true;
    }
    const manifestHashes = extractBlobHashesFromMediaManifest(
      parseMediaManifestJson(row['media_manifest_json']),
    );
    if (manifestHashes.includes(target)) {
      return true;
    }
  }
  return false;
}

export function listCloudSyncDocsWithAssetsInDb(
  db: DatabaseSync,
  ownerId: string | null,
  defaultPolicy: EffectiveSyncPolicy,
): LocalDocument[] {
  if (ownerId === null) {
    return [];
  }
  const rows = db
    .prepare(
      "SELECT * FROM documents WHERE owner_user_id = ? AND deleted_at IS NULL AND sync_status != 'conflict' ORDER BY updated_at DESC",
    )
    .all(ownerId);

  const docs: LocalDocument[] = [];
  for (const row of rows) {
    const doc = mapDocumentRow(row);
    if (resolveEffectiveSyncPolicy(doc.syncPolicy, defaultPolicy) !== 'cloud_sync') {
      continue;
    }
    if (
      doc.assetHashes.length > 0 ||
      doc.mediaManifest.length > 0 ||
      extractBlobHashesFromMarkdown(doc.contentMd).length > 0
    ) {
      docs.push(doc);
    }
  }
  return docs;
}

export function getReferencedBlobHashesAllAccountsInDb(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare(
      'SELECT asset_hashes_json, content_md, media_manifest_json FROM documents WHERE deleted_at IS NULL',
    )
    .all();
  const refs = new Set<string>();
  for (const row of rows) {
    for (const h of asStringArray(row['asset_hashes_json'])) {
      refs.add(h.toLowerCase());
    }
    for (const h of extractBlobHashesFromMarkdown(asString(row['content_md']))) {
      refs.add(h.toLowerCase());
    }
    for (const h of extractBlobHashesFromMediaManifest(
      parseMediaManifestJson(row['media_manifest_json']),
    )) {
      refs.add(h.toLowerCase());
    }
  }
  return refs;
}

export function applyDocumentUpdateInDb(
  db: DatabaseSync,
  existing: LocalDocument,
  defaultPolicy: EffectiveSyncPolicy,
  patch: UpdateLocalDocumentPatch,
): void {
  const now = new Date().toISOString();
  const nextTitle = patch.title ?? existing.title;
  const nextContent = patch.contentMd ?? existing.contentMd;
  const nextFolderPath =
    patch.folderPath !== undefined
      ? normalizeOptionalFolderPath(patch.folderPath)
      : existing.folderPath;
  const nextTags = patch.tags ?? existing.tags;
  const nextSourceUrl = patch.sourceUrl !== undefined ? patch.sourceUrl : existing.sourceUrl;
  const nextAuthor = patch.author !== undefined ? patch.author : existing.author;
  const nextPublishedAt =
    patch.publishedAt !== undefined ? patch.publishedAt : existing.publishedAt;
  const nextClipRule = patch.clipRule !== undefined ? patch.clipRule : existing.clipRule;
  const nextManifest = patch.mediaManifest ?? existing.mediaManifest;
  const nextAssets =
    patch.assetHashes !== undefined
      ? [...patch.assetHashes]
      : patch.contentMd !== undefined || patch.mediaManifest !== undefined
        ? mergeDocumentAssetHashes(undefined, nextContent, nextManifest)
        : [...existing.assetHashes];
  const nextWords = patch.wordCount ?? nextContent.replace(/\s+/g, '').length;
  const effective = resolveEffectiveSyncPolicy(existing.syncPolicy, defaultPolicy);
  const nextStatus: SyncStatus =
    effective === 'cloud_sync' ? 'pending_upload' : existing.syncStatus;

  db.prepare(
    `UPDATE documents
     SET title = ?, content_md = ?, folder_path = ?, tags_json = ?, source_url = ?, author = ?,
         published_at = ?, clip_rule = ?, word_count = ?,
         asset_hashes_json = ?, media_manifest_json = ?, sync_status = ?,
         local_rev = local_rev + 1, updated_at = ?
     WHERE id = ?`,
  ).run(
    nextTitle,
    nextContent,
    nextFolderPath,
    JSON.stringify(nextTags),
    nextSourceUrl,
    nextAuthor,
    nextPublishedAt,
    nextClipRule,
    nextWords,
    JSON.stringify(nextAssets),
    JSON.stringify(nextManifest),
    nextStatus,
    now,
    existing.id,
  );
}
