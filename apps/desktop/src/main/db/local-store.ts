import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  resolveEffectiveSyncPolicy,
  type CloudDocument,
  type DocumentKind,
  type EffectiveSyncPolicy,
  type SiteSpec,
  type SyncPolicy,
  type SyncStatus,
} from '@clipopo/shared';
import { mergeDocumentAssetHashes } from './blob-refs.js';
import { LocalStoreKvAndBlobs } from './local-store-kv.js';
import {
  claimUnownedDocumentsInDb,
  getReferencedBlobHashesAllAccountsInDb,
  isBlobReferencedByCloudSyncDocInDb,
  listCloudSyncDocsWithAssetsInDb,
  reconcileInheritSyncPoliciesInDb,
} from './local-store-policy.js';
import { listDocumentSummariesInDb, type DocumentSearchFilter } from './local-store-search.js';
import { LocalStoreSyncOps, mapDocumentRow } from './local-store-sync.js';
import { runLocalStoreMigrations } from './migrations.js';
import type { SecretCodec } from './secret-codec.js';
import type {
  CachedSiteSpecsState,
  CreateLocalDocumentInput,
  DesktopAuthSession,
  LocalBlobMeta,
  LocalDocument,
  LocalDocumentSummary,
  MirrorConfig,
  UpdateLocalDocumentPatch,
} from './types.js';

function buildCreateAssets(input: CreateLocalDocumentInput): readonly string[] {
  return mergeDocumentAssetHashes(input.assetHashes, input.contentMd, input.mediaManifest);
}

export class LocalStore {
  private readonly db: DatabaseSync;
  private readonly kv: LocalStoreKvAndBlobs;
  private readonly syncOps: LocalStoreSyncOps;

  constructor(dbPath: string, options?: { readonly secretCodec?: SecretCodec }) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    runLocalStoreMigrations(this.db);
    this.kv = new LocalStoreKvAndBlobs(this.db, options?.secretCodec);
    this.syncOps = new LocalStoreSyncOps(this.db);
  }

  close(): void {
    this.db.close();
  }

  private getActiveUserId(): string | null {
    return this.kv.getAuthSession()?.user.id ?? null;
  }

  listDocumentSummaries(filter?: DocumentSearchFilter): LocalDocumentSummary[] {
    return listDocumentSummariesInDb(this.db, this.getActiveUserId(), filter);
  }

  listDocuments(filter?: {
    readonly kind?: DocumentKind;
    readonly query?: string;
    readonly includeDeleted?: boolean;
  }): LocalDocument[] {
    const ownerId = this.getActiveUserId();
    const rows = (
      ownerId === null
        ? this.db
            .prepare('SELECT * FROM documents WHERE owner_user_id IS NULL ORDER BY updated_at DESC')
            .all()
        : this.db
            .prepare('SELECT * FROM documents WHERE owner_user_id = ? ORDER BY updated_at DESC')
            .all(ownerId)
    ).map(mapDocumentRow);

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
    const ownerId = this.getActiveUserId();
    const row =
      ownerId === null
        ? this.db.prepare('SELECT * FROM documents WHERE id = ? AND owner_user_id IS NULL').get(id)
        : this.db
            .prepare('SELECT * FROM documents WHERE id = ? AND owner_user_id = ?')
            .get(id, ownerId);
    return row ? mapDocumentRow(row) : null;
  }

  createDocument(input: CreateLocalDocumentInput): LocalDocument {
    const now = new Date().toISOString();
    const id = input.id ?? randomUUID();
    const ownerId = this.getActiveUserId();
    const policy: SyncPolicy = input.syncPolicy ?? 'inherit';
    const effective = resolveEffectiveSyncPolicy(policy, this.getDefaultSyncPolicy());
    const syncStatus: SyncStatus = effective === 'cloud_sync' ? 'pending_upload' : 'local';
    const wordCount = input.wordCount ?? input.contentMd.replace(/\s+/g, '').length;
    const mediaManifest = input.mediaManifest ?? [];
    const assetHashes = buildCreateAssets(input);

    this.db
      .prepare(
        `INSERT INTO documents (
          id, owner_user_id, kind, title, content_md, tags_json, source_url, author, published_at,
          clip_rule, word_count, asset_hashes_json, media_manifest_json, sync_policy, sync_status,
          base_version, local_rev, conflict_of, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, NULL, ?, ?, NULL)`,
      )
      .run(
        id,
        ownerId,
        input.kind,
        input.title,
        input.contentMd,
        JSON.stringify(input.tags ?? []),
        input.sourceUrl ?? null,
        input.author ?? null,
        input.publishedAt ?? null,
        input.clipRule ?? null,
        wordCount,
        JSON.stringify(assetHashes),
        JSON.stringify(mediaManifest),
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
    const nextManifest = patch.mediaManifest ?? existing.mediaManifest;
    const nextAssets =
      patch.assetHashes !== undefined
        ? [...patch.assetHashes]
        : patch.contentMd !== undefined || patch.mediaManifest !== undefined
          ? mergeDocumentAssetHashes(undefined, nextContent, nextManifest)
          : [...existing.assetHashes];
    const nextWords = patch.wordCount ?? nextContent.replace(/\s+/g, '').length;

    const effective = resolveEffectiveSyncPolicy(existing.syncPolicy, this.getDefaultSyncPolicy());
    const nextStatus: SyncStatus =
      effective === 'cloud_sync' ? 'pending_upload' : existing.syncStatus;

    this.db
      .prepare(
        `UPDATE documents
         SET title = ?, content_md = ?, tags_json = ?, word_count = ?,
             asset_hashes_json = ?, media_manifest_json = ?, sync_status = ?,
             local_rev = local_rev + 1, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextTitle,
        nextContent,
        JSON.stringify(nextTags),
        nextWords,
        JSON.stringify(nextAssets),
        JSON.stringify(nextManifest),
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
    const nextStatus: SyncStatus =
      effective === 'local_only'
        ? existing.baseVersion > 0
          ? 'pending_cloud_revoke'
          : 'local'
        : 'pending_upload';

    this.db
      .prepare(
        'UPDATE documents SET sync_policy = ?, sync_status = ?, local_rev = local_rev + 1, updated_at = ? WHERE id = ?',
      )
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
      .prepare(
        'UPDATE documents SET deleted_at = ?, sync_status = ?, local_rev = local_rev + 1, updated_at = ? WHERE id = ?',
      )
      .run(now, nextStatus, now, id);
    return this.getDocument(id);
  }

  claimUnownedDocuments(userId: string): number {
    const session = this.kv.getAuthSession();
    this.kv.claimLegacySyncCursor(userId, session?.serverUrl);
    return claimUnownedDocumentsInDb(this.db, userId, this.getDefaultSyncPolicy());
  }

  getPendingUploadDocs(): LocalDocument[] {
    return this.syncOps.getPendingUploadDocs(this.getActiveUserId());
  }
  getPendingRevokeDocs(): LocalDocument[] {
    return this.syncOps.getPendingRevokeDocs(this.getActiveUserId());
  }
  markDocSynced(
    id: string,
    version: number,
    updatedAt: string,
    expectedLocalRev?: number,
  ): boolean {
    return this.syncOps.markDocSynced(id, version, updatedAt, expectedLocalRev);
  }
  markDocRevoked(id: string, expectedLocalRev?: number): boolean {
    return this.syncOps.markDocRevoked(id, expectedLocalRev);
  }
  recordConflictCopy(
    localDoc: LocalDocument,
    serverDoc: CloudDocument,
  ): { readonly conflictDoc: LocalDocument; readonly updatedDoc: LocalDocument } {
    return this.syncOps.recordConflictCopy(localDoc, serverDoc);
  }
  applyRemoteDocument(
    remote: CloudDocument,
    ownerUserId?: string,
  ): { readonly doc: LocalDocument; readonly conflictDoc?: LocalDocument } {
    return this.syncOps.applyRemoteDocument(
      remote,
      ownerUserId ?? this.getActiveUserId() ?? remote.userId,
    );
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
  listAllBlobs(): LocalBlobMeta[] {
    return this.kv.listAllBlobs();
  }
  getReferencedBlobHashesAllAccounts(): Set<string> {
    return getReferencedBlobHashesAllAccountsInDb(this.db);
  }
  isBlobReferencedByCloudSyncDoc(hash: string): boolean {
    return isBlobReferencedByCloudSyncDocInDb(
      this.db,
      this.getActiveUserId(),
      this.getDefaultSyncPolicy(),
      hash,
    );
  }
  listCloudSyncDocsWithAssets(): LocalDocument[] {
    return listCloudSyncDocsWithAssetsInDb(
      this.db,
      this.getActiveUserId(),
      this.getDefaultSyncPolicy(),
    );
  }
  getAuthSession(): DesktopAuthSession | null {
    return this.kv.getAuthSession();
  }
  setAuthSession(session: DesktopAuthSession | null): void {
    this.kv.setAuthSession(session);
  }
  getDeviceIdForEmail(email: string, serverUrl?: string): string | null {
    return this.kv.getDeviceIdForEmail(email, serverUrl);
  }
  setDeviceIdForEmail(email: string, deviceId: string, serverUrl?: string): void {
    this.kv.setDeviceIdForEmail(email, deviceId, serverUrl);
  }
  getSyncCursor(): number {
    const session = this.kv.getAuthSession();
    return this.kv.getSyncCursor(session?.user.id, session?.serverUrl);
  }
  setSyncCursor(cursor: number): void {
    const session = this.kv.getAuthSession();
    this.kv.setSyncCursor(cursor, session?.user.id, session?.serverUrl);
  }
  getDefaultSyncPolicy(): EffectiveSyncPolicy {
    return this.kv.getDefaultSyncPolicy();
  }

  setDefaultSyncPolicy(policy: EffectiveSyncPolicy): number {
    this.kv.setDefaultSyncPolicy(policy);
    return reconcileInheritSyncPoliciesInDb(this.db, this.getActiveUserId(), policy);
  }

  getMirrorConfig(): MirrorConfig {
    return this.kv.getMirrorConfig();
  }
  setMirrorConfig(config: MirrorConfig): void {
    this.kv.setMirrorConfig(config);
  }
  getCachedSiteSpecs(): CachedSiteSpecsState | null {
    return this.kv.getCachedSiteSpecs();
  }
  setCachedSiteSpecs(state: CachedSiteSpecsState): void {
    this.kv.setCachedSiteSpecs(state);
  }
  getCachedSiteSpecsList(): SiteSpec[] {
    return [...(this.getCachedSiteSpecs()?.specs ?? [])];
  }
  getKv(key: string): string | null {
    return this.kv.getKv(key);
  }
  setKv(key: string, value: string): void {
    this.kv.setKv(key, value);
  }
  getDatabase(): DatabaseSync {
    return this.db;
  }
}
