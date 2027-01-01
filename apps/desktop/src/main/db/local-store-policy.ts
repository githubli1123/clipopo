import type { DatabaseSync } from 'node:sqlite';
import { RECYCLE_BIN_RETENTION_DAYS } from '@clipopo/shared';
import {
  extractBlobHashesFromMarkdown,
  extractBlobHashesFromMediaManifest,
  parseMediaManifestJson,
} from './blob-refs.js';
import { asString, asStringArray } from './local-store-kv.js';
import { CAPTURE_SOURCE_PREFIX } from './local-media.js';
import { mapDocumentRow } from './local-store-sync.js';
import type { LocalDocument } from './types.js';

export function isBlobReferencedByCloudSyncDocInDb(
  db: DatabaseSync,
  workspace: string,
  hash: string,
): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM documents d, json_each(d.asset_hashes_json) AS asset
      WHERE d.workspace = ? AND d.deleted_at IS NULL AND asset.value = ? LIMIT 1`,
    )
    .get(workspace, hash.toLowerCase());
}

export function listCloudSyncDocsWithAssetsInDb(
  db: DatabaseSync,
  workspace: string,
): LocalDocument[] {
  return db
    .prepare(
      `SELECT * FROM documents WHERE workspace = ? AND deleted_at IS NULL
      AND json_array_length(asset_hashes_json) > 0 ORDER BY updated_at DESC`,
    )
    .all(workspace)
    .map(mapDocumentRow);
}

export function getReferencedBlobHashesAllAccountsInDb(
  db: DatabaseSync,
  except?: { workspace: string; id: string },
): Set<string> {
  const retained = `d.deleted_at IS NULL OR julianday(d.deleted_at) > julianday('now') - ?`;
  const rows = db
    .prepare(
      `SELECT asset_hashes_json, content_md, media_manifest_json FROM documents d WHERE (${retained}) AND NOT (workspace = ? AND id = ?)`,
    )
    .all(RECYCLE_BIN_RETENTION_DAYS, except?.workspace ?? '', except?.id ?? '');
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
  const localMedia = db
    .prepare(
      `SELECT m.hash FROM local_media m JOIN documents d ON d.cache_key = m.cache_key WHERE ${retained}`,
    )
    .all(RECYCLE_BIN_RETENTION_DAYS);
  for (const row of localMedia) refs.add(asString(row['hash']));
  const pending = db
    .prepare(
      `SELECT json_extract(value, '$.hash') AS hash FROM kv_state
       WHERE key GLOB ? AND json_valid(value)`,
    )
    .all(CAPTURE_SOURCE_PREFIX + '*');
  for (const row of pending) refs.add(asString(row['hash']));
  return refs;
}
