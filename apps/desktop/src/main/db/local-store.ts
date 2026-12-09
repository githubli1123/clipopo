import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  resolveEffectiveSyncPolicy,
  type CleanRule,
  type CloudDocument,
  type DocumentKind,
  type EffectiveSyncPolicy,
  type SyncPolicy,
  type SyncStatus,
} from '@clipopo/shared';
import { LocalStoreKvAndBlobs } from './local-store-kv.js';
import { LocalStoreSyncOps, mapDocumentRow } from './local-store-sync.js';
import type {
  CachedRulesState,
  CreateLocalDocumentInput,
  DesktopAuthSession,
  LocalBlobMeta,
  LocalDocument,
  MirrorConfig,
  UpdateLocalDocumentPatch,
} from './types.js';

export class LocalStore {
  private readonly db: DatabaseSync;
  private readonly kv: LocalStoreKvAndBlobs;
  private readonly syncOps: LocalStoreSyncOps;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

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
    this.kv = new LocalStoreKvAndBlobs(this.db);
    this.syncOps = new LocalStoreSyncOps(this.db);
  }

  close(): void {
    this.db.close();
  }

  listDocuments(filter?: {
    readonly kind?: DocumentKind;
    readonly query?: string;
    readonly includeDeleted?: boolean;
  }): LocalDocument[] {
    const rows = this.db
      .prepare('SELECT * FROM documents ORDER BY updated_at DESC')
      .all()
      .map(mapDocumentRow);

    const q = filter?.query?.trim().toLowerCase() ?? '';
    return rows.filter((doc) => {
      if (!filter?.includeDeleted && doc.deletedAt !== null) {
        return false;
      }
      if (filter?.kind && doc.kind !== filter.kind) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        doc.title.toLowerCase().includes(q) ||
        doc.contentMd.toLowerCase().includes(q) ||
        (doc.sourceUrl?.toLowerCase().includes(q) ?? false) ||
        doc.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }

  getDocument(id: string): LocalDocument | null {
    const row = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
    return row ? mapDocumentRow(row) : null;
  }

  createDocument(input: CreateLocalDocumentInput): LocalDocument {
    const now = new Date().toISOString();
    const id = input.id ?? randomUUID();
    const policy: SyncPolicy = input.syncPolicy ?? 'inherit';
    const effective = resolveEffectiveSyncPolicy(policy, this.getDefaultSyncPolicy());
    const syncStatus: SyncStatus = effective === 'cloud_sync' ? 'pending_upload' : 'local';
    const wordCount = input.wordCount ?? input.contentMd.replace(/\s+/g, '').length;

    this.db
      .prepare(
        `INSERT INTO documents (
          id, kind, title, content_md, tags_json, source_url, author, published_at,
          clip_rule, word_count, asset_hashes_json, sync_policy, sync_status,
          base_version, conflict_of, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, NULL)`,
      )
      .run(
        id,
        input.kind,
        input.title,
        input.contentMd,
        JSON.stringify(input.tags ?? []),
        input.sourceUrl ?? null,
        input.author ?? null,
        input.publishedAt ?? null,
        input.clipRule ?? null,
        wordCount,
        JSON.stringify(input.assetHashes ?? []),
        policy,
        syncStatus,
        now,
        now,
      );

    const created = this.getDocument(id);
    if (!created) {
      throw new Error(`Failed to read created document ${id}`);
    }
    return created;
  }

  updateDocument(id: string, patch: UpdateLocalDocumentPatch): LocalDocument | null {
    const existing = this.getDocument(id);
    if (!existing) {
      return null;
    }
    const now = new Date().toISOString();
    const nextTitle = patch.title ?? existing.title;
    const nextContent = patch.contentMd ?? existing.contentMd;
    const nextTags = patch.tags ?? existing.tags;
    const nextAssets = patch.assetHashes ?? existing.assetHashes;
    const nextWords = patch.wordCount ?? nextContent.replace(/\s+/g, '').length;

    const effective = resolveEffectiveSyncPolicy(existing.syncPolicy, this.getDefaultSyncPolicy());
    const nextStatus: SyncStatus =
      effective === 'cloud_sync' ? 'pending_upload' : existing.syncStatus;

    this.db
      .prepare(
        `UPDATE documents
         SET title = ?, content_md = ?, tags_json = ?, word_count = ?,
             asset_hashes_json = ?, sync_status = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextTitle,
        nextContent,
        JSON.stringify(nextTags),
        nextWords,
        JSON.stringify(nextAssets),
        nextStatus,
        now,
        id,
      );
    return this.getDocument(id);
  }

  setDocumentSyncPolicy(id: string, policy: SyncPolicy): LocalDocument | null {
    const existing = this.getDocument(id);
    if (!existing) {
      return null;
    }
    const effective = resolveEffectiveSyncPolicy(policy, this.getDefaultSyncPolicy());
    let nextStatus: SyncStatus;
    if (effective === 'local_only') {
      nextStatus = existing.baseVersion > 0 ? 'pending_cloud_revoke' : 'local';
    } else {
      nextStatus = 'pending_upload';
    }

    this.db
      .prepare('UPDATE documents SET sync_policy = ?, sync_status = ?, updated_at = ? WHERE id = ?')
      .run(policy, nextStatus, new Date().toISOString(), id);

    return this.getDocument(id);
  }

  softDeleteDocument(id: string): LocalDocument | null {
    const existing = this.getDocument(id);
    if (!existing) {
      return null;
    }
    const now = new Date().toISOString();
    const effective = resolveEffectiveSyncPolicy(existing.syncPolicy, this.getDefaultSyncPolicy());
    const nextStatus: SyncStatus =
      effective === 'cloud_sync' && existing.baseVersion > 0 ? 'pending_upload' : 'deleted';

    this.db
      .prepare('UPDATE documents SET deleted_at = ?, sync_status = ?, updated_at = ? WHERE id = ?')
      .run(now, nextStatus, now, id);
    return this.getDocument(id);
  }

  getPendingUploadDocs(): LocalDocument[] {
    return this.syncOps.getPendingUploadDocs();
  }
  getPendingRevokeDocs(): LocalDocument[] {
    return this.syncOps.getPendingRevokeDocs();
  }
  markDocSynced(id: string, version: number, updatedAt: string): void {
    this.syncOps.markDocSynced(id, version, updatedAt);
  }
  markDocRevoked(id: string): void {
    this.syncOps.markDocRevoked(id);
  }
  recordConflictCopy(
    localDoc: LocalDocument,
    serverDoc: CloudDocument,
  ): { readonly conflictDoc: LocalDocument; readonly updatedDoc: LocalDocument } {
    return this.syncOps.recordConflictCopy(localDoc, serverDoc);
  }
  applyRemoteDocument(remote: CloudDocument): {
    readonly doc: LocalDocument;
    readonly conflictDoc?: LocalDocument;
  } {
    return this.syncOps.applyRemoteDocument(remote);
  }

  recordBlob(meta: LocalBlobMeta): void {
    this.kv.recordBlob(meta);
  }
  getBlobMeta(hash: string): LocalBlobMeta | null {
    return this.kv.getBlobMeta(hash);
  }
  removeBlobMeta(hash: string): void {
    this.kv.removeBlobMeta(hash);
  }
  getAuthSession(): DesktopAuthSession | null {
    return this.kv.getAuthSession();
  }
  setAuthSession(session: DesktopAuthSession | null): void {
    this.kv.setAuthSession(session);
  }
  getSyncCursor(): number {
    return this.kv.getSyncCursor();
  }
  setSyncCursor(cursor: number): void {
    this.kv.setSyncCursor(cursor);
  }
  getDefaultSyncPolicy(): EffectiveSyncPolicy {
    return this.kv.getDefaultSyncPolicy();
  }
  setDefaultSyncPolicy(policy: EffectiveSyncPolicy): void {
    this.kv.setDefaultSyncPolicy(policy);
  }
  getMirrorConfig(): MirrorConfig {
    return this.kv.getMirrorConfig();
  }
  setMirrorConfig(config: MirrorConfig): void {
    this.kv.setMirrorConfig(config);
  }
  getCachedRules(): CachedRulesState | null {
    return this.kv.getCachedRules();
  }
  setCachedRules(state: CachedRulesState): void {
    this.kv.setCachedRules(state);
  }
  getCachedRulesList(): CleanRule[] {
    return [...(this.getCachedRules()?.rules ?? [])];
  }
}
