import type { DatabaseSync } from 'node:sqlite';

export const CURRENT_SCHEMA_VERSION = 3;

function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get();
  const raw = row ? row['user_version'] : 0;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
}

function getColumnNames(db: DatabaseSync, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all();
  const names = new Set<string>();
  for (const row of rows) {
    const colName = row['name'];
    if (typeof colName === 'string') {
      names.add(colName);
    }
  }
  return names;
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
      conflict_of TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_documents_updated ON documents(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_documents_sync_status ON documents(sync_status);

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
  `);
}

function applyV2(db: DatabaseSync): void {
  const cols = getColumnNames(db, 'documents');
  if (!cols.has('owner_user_id')) {
    db.exec('ALTER TABLE documents ADD COLUMN owner_user_id TEXT');
  }
  if (!cols.has('local_rev')) {
    db.exec('ALTER TABLE documents ADD COLUMN local_rev INTEGER NOT NULL DEFAULT 1');
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_documents_owner_updated ON documents(owner_user_id, updated_at DESC)',
  );
}

function applyV3(db: DatabaseSync): void {
  db.exec(`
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

    INSERT INTO documents_fts(documents_fts) VALUES('rebuild');
  `);
}

export function runLocalStoreMigrations(db: DatabaseSync): void {
  let version = readUserVersion(db);
  if (version < 1) {
    runMigration(db, 1, () => applyV1(db));
    version = 1;
  }
  if (version < 2) {
    runMigration(db, 2, () => applyV2(db));
    version = 2;
  }
  if (version < 3) {
    runMigration(db, 3, () => applyV3(db));
  }
}
