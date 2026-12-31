import type { DatabaseSync } from 'node:sqlite';

export const CURRENT_SCHEMA_VERSION = 7;

export function runLocalStoreMigrations(db: DatabaseSync): void {
  const version = db.prepare('PRAGMA user_version').get()?.['user_version'];
  if (version === CURRENT_SCHEMA_VERSION) return;
  if (version !== 0 || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
    throw new Error('此数据库与当前桌面端不兼容，请使用独立的新目录。原数据未迁移。');
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
    CREATE TABLE documents (
      cache_key TEXT PRIMARY KEY NOT NULL,
      workspace TEXT NOT NULL,
      id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      folder_path TEXT,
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
      media_manifest_json TEXT NOT NULL DEFAULT '[]',
      base_version INTEGER NOT NULL,
      sync_seq INTEGER NOT NULL,
      has_previous_snapshot INTEGER NOT NULL DEFAULT 0,
      local_rev INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      UNIQUE (workspace, id)
    );

    CREATE INDEX idx_documents_workspace_updated ON documents(workspace, updated_at DESC);

    CREATE TABLE local_media (
      cache_key TEXT NOT NULL REFERENCES documents(cache_key) ON DELETE CASCADE,
      media_id TEXT NOT NULL,
      source_url TEXT NOT NULL,
      hash TEXT NOT NULL,
      PRIMARY KEY (cache_key, media_id)
    );

    CREATE TABLE video_transcript_cache (
      source_key TEXT PRIMARY KEY,
      source_type TEXT NOT NULL,
      language TEXT,
      segments_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE blobs (
      hash TEXT PRIMARY KEY,
      byte_size INTEGER NOT NULL,
      mime_type TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE kv_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE documents_fts USING fts5(
      title,
      content_md,
      tags_json,
      source_url,
      content='documents',
      content_rowid='rowid',
      tokenize='trigram'
    );

    CREATE TRIGGER documents_fts_ai AFTER INSERT ON documents BEGIN
      INSERT INTO documents_fts(rowid, title, content_md, tags_json, source_url)
      VALUES (new.rowid, new.title, new.content_md, new.tags_json, new.source_url);
    END;

    CREATE TRIGGER documents_fts_ad AFTER DELETE ON documents BEGIN
      INSERT INTO documents_fts(documents_fts, rowid, title, content_md, tags_json, source_url)
      VALUES ('delete', old.rowid, old.title, old.content_md, old.tags_json, old.source_url);
    END;

    CREATE TRIGGER documents_fts_au
    AFTER UPDATE OF title, content_md, tags_json, source_url ON documents BEGIN
      INSERT INTO documents_fts(documents_fts, rowid, title, content_md, tags_json, source_url)
      VALUES ('delete', old.rowid, old.title, old.content_md, old.tags_json, old.source_url);
      INSERT INTO documents_fts(rowid, title, content_md, tags_json, source_url)
      VALUES (new.rowid, new.title, new.content_md, new.tags_json, new.source_url);
    END;

    PRAGMA user_version = ${String(CURRENT_SCHEMA_VERSION)};`);
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
