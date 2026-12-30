import type { DatabaseSync } from 'node:sqlite';

import { migrateLocalMedia } from './local-media.js';
import { accountScope } from './workspace.js';

export const CURRENT_SCHEMA_VERSION = 6;

function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get();
  const raw = row ? row['user_version'] : 0;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
}

function runMigration(db: DatabaseSync, targetVersion: number, apply: () => void): void {
  db.exec('BEGIN');
  try {
    apply();
    db.exec(`PRAGMA user_version = ${String(targetVersion)}`);
    db.exec('COMMIT');
  } catch (error: unknown) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function applyV1(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      content_md TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      source_url TEXT,
      author TEXT,
      published_at TEXT,
      clip_rule TEXT,
      word_count INTEGER NOT NULL DEFAULT 0,
      asset_hashes_json TEXT NOT NULL DEFAULT '[]',
      sync_policy TEXT NOT NULL DEFAULT 'inherit',
      sync_status TEXT NOT NULL DEFAULT 'local',
      base_version INTEGER NOT NULL DEFAULT 0,
      local_rev INTEGER NOT NULL DEFAULT 1,
      conflict_of TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_documents_updated ON documents(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_documents_sync_status ON documents(sync_status);
    CREATE INDEX IF NOT EXISTS idx_documents_owner_updated ON documents(owner_user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS blobs (
      hash TEXT PRIMARY KEY,
      byte_size INTEGER NOT NULL,
      mime_type TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kv_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
      title,
      content_md,
      tags_json,
      source_url,
      content='documents',
      content_rowid='rowid',
      tokenize='trigram'
    );

    CREATE TRIGGER IF NOT EXISTS documents_fts_ai AFTER INSERT ON documents BEGIN
      INSERT INTO documents_fts(rowid, title, content_md, tags_json, source_url)
      VALUES (new.rowid, new.title, new.content_md, new.tags_json, new.source_url);
    END;

    CREATE TRIGGER IF NOT EXISTS documents_fts_ad AFTER DELETE ON documents BEGIN
      INSERT INTO documents_fts(documents_fts, rowid, title, content_md, tags_json, source_url)
      VALUES ('delete', old.rowid, old.title, old.content_md, old.tags_json, old.source_url);
    END;

    CREATE TRIGGER IF NOT EXISTS documents_fts_au
    AFTER UPDATE OF title, content_md, tags_json, source_url ON documents BEGIN
      INSERT INTO documents_fts(documents_fts, rowid, title, content_md, tags_json, source_url)
      VALUES ('delete', old.rowid, old.title, old.content_md, old.tags_json, old.source_url);
      INSERT INTO documents_fts(rowid, title, content_md, tags_json, source_url)
      VALUES (new.rowid, new.title, new.content_md, new.tags_json, new.source_url);
    END;
  `);
}

function applyV2(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(documents)').all() as Array<{
    readonly name?: unknown;
  }>;
  const hasMediaManifest = columns.some((c) => c.name === 'media_manifest_json');
  if (!hasMediaManifest) {
    db.exec("ALTER TABLE documents ADD COLUMN media_manifest_json TEXT NOT NULL DEFAULT '[]'");
  }
}

function applyV3(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS video_transcript_cache (
      source_key TEXT PRIMARY KEY,
      source_type TEXT NOT NULL,
      language TEXT,
      segments_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

function applyV4(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(documents)').all() as Array<{
    readonly name?: unknown;
  }>;
  const hasFolderPath = columns.some((c) => c.name === 'folder_path');
  if (!hasFolderPath) {
    db.exec('ALTER TABLE documents ADD COLUMN folder_path TEXT');
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_documents_owner_folder ON documents(owner_user_id, folder_path)',
  );
}

// V4 keyed rows by document ID alone. Retain that key for the local row, while
// separating confirmed cache entries from old unsubmitted drafts with the same ID.
function applyV5(db: DatabaseSync): void {
  db.exec(`
    ALTER TABLE documents RENAME COLUMN id TO cache_key;
    ALTER TABLE documents ADD COLUMN id TEXT NOT NULL DEFAULT '';
    ALTER TABLE documents ADD COLUMN workspace TEXT NOT NULL DEFAULT '';
    ALTER TABLE documents ADD COLUMN sync_seq INTEGER;
    ALTER TABLE documents ADD COLUMN has_previous_snapshot INTEGER NOT NULL DEFAULT 0;
    UPDATE documents SET id = cache_key;
    UPDATE documents SET workspace = 'guest' WHERE owner_user_id IS NULL;

    CREATE TABLE local_media (
      cache_key TEXT NOT NULL REFERENCES documents(cache_key) ON DELETE CASCADE,
      media_id TEXT NOT NULL,
      source_url TEXT NOT NULL,
      hash TEXT NOT NULL,
      PRIMARY KEY (cache_key, media_id)
    );
  `);

  const account = db
    .prepare(
      `
    SELECT json_extract(value, '$.user.id') AS user_id, json_extract(value, '$.serverUrl') AS url
      FROM kv_state WHERE key = 'auth_session' AND json_valid(value)
  `,
    )
    .get();
  const keys = db.prepare("SELECT key FROM kv_state WHERE key GLOB 'sync_cursor:*'").all();
  const owners = db
    .prepare('SELECT DISTINCT owner_user_id FROM documents WHERE owner_user_id IS NOT NULL')
    .all();
  const setScope = db.prepare('UPDATE documents SET workspace = ? WHERE owner_user_id = ?');
  for (const row of owners) {
    const id = String(row['owner_user_id']);
    const servers = new Set<string>();
    if (account?.['user_id'] === id && typeof account['url'] === 'string') {
      servers.add(accountScope(account['url'], id));
    }
    for (const key of keys) {
      const name = String(key['key']);
      if (name.startsWith('sync_cursor:http') && name.endsWith(':' + id)) {
        servers.add(accountScope(name.slice('sync_cursor:'.length, -id.length - 1), id));
      }
    }
    if (servers.size === 1) setScope.run([...servers][0]!, id);
  }

  db.exec(`
    UPDATE documents SET sync_seq = 0, sync_policy = 'cloud_sync'
      WHERE owner_user_id IS NOT NULL AND base_version > 0
        AND sync_status IN ('synced','deleted') AND conflict_of IS NULL
        AND (sync_policy = 'cloud_sync' OR (sync_policy = 'inherit' AND NOT EXISTS (
          SELECT 1 FROM kv_state WHERE key = 'default_sync_policy' AND value = 'local_only'
        )));
    CREATE UNIQUE INDEX idx_documents_cache ON documents(workspace, id) WHERE sync_seq IS NOT NULL;
    CREATE UNIQUE INDEX idx_documents_legacy ON documents(workspace, id) WHERE sync_seq IS NULL;
    CREATE INDEX idx_documents_workspace_updated ON documents(workspace, updated_at DESC);

    -- The old cursor can skip rows lacking sync_seq and snapshot availability.
    DELETE FROM kv_state WHERE key = 'sync_cursor' OR key GLOB 'sync_cursor:*';
  `);
  migrateLocalMedia(db);
}

export function runLocalStoreMigrations(db: DatabaseSync): void {
  const version = readUserVersion(db);
  if (version < 1) {
    runMigration(db, 1, () => applyV1(db));
  }
  if (version < 2) {
    runMigration(db, 2, () => applyV2(db));
  }
  if (version < 3) {
    runMigration(db, 3, () => applyV3(db));
  }
  if (version < 4) {
    runMigration(db, 4, () => applyV4(db));
  }
  if (version < 5) {
    runMigration(db, 5, () => applyV5(db));
  }
  if (version < CURRENT_SCHEMA_VERSION) {
    runMigration(db, CURRENT_SCHEMA_VERSION, () => {
      // V5 must classify inherited private drafts before removing the old preference.
      db.exec(`
        DELETE FROM kv_state WHERE key IN ('default_sync_policy', 'video_ai_providers');
        UPDATE documents SET sync_status = 'local' WHERE sync_seq IS NULL AND sync_status = 'synced';
        ALTER TABLE documents DROP COLUMN sync_policy;
      `);
    });
  }
}
