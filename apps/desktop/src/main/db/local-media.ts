import type { DatabaseSync } from 'node:sqlite';
import { BlobHashHexSchema, MAX_CLOUD_BLOB_BYTES } from '@clipopo/shared';
import { parseMediaManifestJson } from './blob-refs.js';
import { asString, asStringArray } from './local-store-kv.js';
import type { LocalDocument } from './types.js';

export function rememberLocalMediaInDb(
  db: DatabaseSync,
  workspace: string,
  docId: string,
  mediaId: string,
  sourceUrl: string,
  hash: string | null,
): void {
  const doc = db
    .prepare(
      'SELECT cache_key FROM documents WHERE workspace = ? AND id = ? AND sync_seq IS NOT NULL',
    )
    .get(workspace, docId);
  if (!doc) throw new Error('未找到当前账号的云端文档');
  const key = asString(doc['cache_key']);
  if (hash === null) {
    db.prepare(
      'DELETE FROM local_media WHERE cache_key = ? AND media_id = ? AND source_url = ?',
    ).run(key, mediaId, sourceUrl);
    return;
  }
  db.prepare(
    `INSERT INTO local_media (cache_key, media_id, source_url, hash) VALUES (?, ?, ?, ?)
      ON CONFLICT(cache_key, media_id) DO UPDATE SET source_url = excluded.source_url, hash = excluded.hash`,
  ).run(key, mediaId, sourceUrl, BlobHashHexSchema.parse(hash));
}

// Keep the wire manifest untouched. Only local playback and export see CAS overrides.
export function withLocalMedia(
  db: DatabaseSync,
  workspace: string,
  doc: LocalDocument,
): LocalDocument {
  if (doc.syncSeq === undefined || doc.mediaManifest.length === 0) return doc;
  const rows = db
    .prepare(
      `SELECT m.media_id, m.source_url, m.hash FROM local_media m
      JOIN documents d ON d.cache_key = m.cache_key
      WHERE d.workspace = ? AND d.id = ? AND d.sync_seq IS NOT NULL`,
    )
    .all(workspace, doc.id);
  if (rows.length === 0) return doc;
  const byId = new Map(rows.map((row) => [row['media_id'], row]));
  const assetHashes = new Set(doc.assetHashes);
  const mediaManifest = doc.mediaManifest.map((asset) => {
    const mapped = (id: string, url?: string) => {
      const row = byId.get(id);
      if (!url || row?.['source_url'] !== url) return;
      const hash = asString(row['hash']);
      assetHashes.add(hash);
      return hash;
    };
    const next = { ...asset };
    const blobHash = !asset.blobHash && mapped(asset.id, asset.sourceUrl);
    if (blobHash) {
      next.blobHash = blobHash;
      next.status = 'local';
      if (asset.kind === 'live_photo') next.posterBlobHash = blobHash;
      else if (asset.kind !== 'image' && asset.archiveState !== 'failed')
        next.archiveState = 'archived';
    }
    const poster = !next.posterBlobHash && mapped('poster:' + asset.id, asset.posterUrl);
    if (poster) next.posterBlobHash = poster;
    const motion = !next.motionBlobHash && mapped('motion:' + asset.id, asset.motionUrl);
    if (motion) next.motionBlobHash = motion;
    return next;
  });
  return { ...doc, mediaManifest, assetHashes: [...assetHashes] };
}

// V4 could embed a device-only hash in an otherwise synced row. Move that
// reference before the first pull replaces the manifest with the server's copy.
export function migrateLocalMedia(db: DatabaseSync): void {
  const large = new Set(
    db
      .prepare('SELECT hash FROM blobs WHERE byte_size > ?')
      .all(MAX_CLOUD_BLOB_BYTES)
      .map((row) => asString(row['hash'])),
  );
  if (!large.size) return;
  const docs = db
    .prepare(
      `SELECT cache_key, media_manifest_json, asset_hashes_json FROM documents
      WHERE sync_seq IS NOT NULL AND media_manifest_json != '[]'`,
    )
    .all();
  const remember = db.prepare(
    'INSERT INTO local_media (cache_key, media_id, source_url, hash) VALUES (?, ?, ?, ?)',
  );
  const write = db.prepare(
    'UPDATE documents SET media_manifest_json = ?, asset_hashes_json = ? WHERE cache_key = ?',
  );
  for (const row of docs) {
    const key = asString(row['cache_key']);
    const assets = parseMediaManifestJson(row['media_manifest_json']);
    let changed = false;
    for (const asset of assets) {
      if (!asset.blobHash || !large.has(asset.blobHash)) continue;
      remember.run(key, asset.id, asset.sourceUrl, asset.blobHash);
      asset.blobHash = null;
      asset.status = 'remote_only';
      asset.archiveState = 'metadata_only';
      changed = true;
    }
    if (!changed) continue;
    const hashes = asStringArray(row['asset_hashes_json']).filter((hash) => !large.has(hash));
    write.run(JSON.stringify(assets), JSON.stringify(hashes), key);
  }
}
