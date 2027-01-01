import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  throwAppError,
  type CloudDocument,
  type DocumentKind,
  type SiteSpec,
} from '@clipopo/shared';
import { rememberLocalMediaInDb, withLocalMedia } from './local-media.js';
import { documentScope } from './workspace.js';
import { LocalStoreKvAndBlobs } from './local-store-kv.js';
import {
  getReferencedBlobHashesAllAccountsInDb,
  isBlobReferencedByCloudSyncDocInDb,
  listCloudSyncDocsWithAssetsInDb,
} from './local-store-policy.js';
import { listDocumentSummariesInDb, type DocumentSearchFilter } from './local-store-search.js';
import { applyRemoteDocumentInDb, getStoredDocument, mapDocumentRow } from './local-store-sync.js';
import { runLocalStoreMigrations } from './migrations.js';
import type { SecretCodec } from './secret-codec.js';
import type {
  CachedSiteSpecsState,
  DesktopAuthSession,
  LocalBlobMeta,
  LocalDocument,
  LocalDocumentSummary,
  MirrorConfig,
} from './types.js';

export class LocalStore {
  private readonly db: DatabaseSync;
  private readonly kv: LocalStoreKvAndBlobs;

  private workspace = new AbortController();
  private readonly onWorkspaceChange?: () => void;

  get workspaceSignal(): AbortSignal {
    return this.workspace.signal;
  }

  constructor(
    dbPath: string,
    options?: { readonly secretCodec?: SecretCodec; readonly onWorkspaceChange?: () => void },
  ) {
    this.onWorkspaceChange = options?.onWorkspaceChange;
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    try {
      runLocalStoreMigrations(this.db);
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    } catch (error) {
      this.db.close();
      throw error;
    }
    this.kv = new LocalStoreKvAndBlobs(this.db, options?.secretCodec);
  }

  close(): void {
    this.db.close();
  }

  private get scope(): string {
    return documentScope(this.getAuthSession());
  }

  listDocumentSummaries(filter?: DocumentSearchFilter): LocalDocumentSummary[] {
    return listDocumentSummariesInDb(this.db, this.scope, filter);
  }

  listDocuments(filter?: {
    readonly kind?: DocumentKind;
    readonly query?: string;
    readonly includeDeleted?: boolean;
  }): LocalDocument[] {
    const scope = this.scope;
    const rows = this.db
      .prepare(`SELECT d.* FROM documents d WHERE d.workspace = ? ORDER BY d.updated_at DESC`)
      .all(scope)
      .map((row) => withLocalMedia(this.db, scope, mapDocumentRow(row)));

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
    const scope = this.scope;
    const doc = getStoredDocument(this.db, scope, id);
    return doc ? withLocalMedia(this.db, scope, doc) : null;
  }

  getCloudDocument(id: string): LocalDocument | null {
    return getStoredDocument(this.db, this.scope, id);
  }

  rememberLocalMedia(docId: string, mediaId: string, sourceUrl: string, hash: string | null): void {
    rememberLocalMediaInDb(this.db, this.scope, docId, mediaId, sourceUrl, hash);
  }

  private writeTransaction<T>(write: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  applyRemoteDocument(remote: CloudDocument, ownerUserId?: string) {
    const session = this.getAuthSession();
    if (
      !session ||
      session.user.id !== remote.userId ||
      (ownerUserId !== undefined && ownerUserId !== remote.userId)
    ) {
      throw new Error('Remote document belongs to a different workspace');
    }
    const scope = documentScope(session);
    return this.writeTransaction(() => {
      const applied = applyRemoteDocumentInDb(this.db, scope, remote);
      const doc = getStoredDocument(this.db, scope, remote.id)!;
      return { doc: withLocalMedia(this.db, scope, doc), applied };
    });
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
  getReferencedBlobHashesAllAccounts(exceptCloudDocId?: string): Set<string> {
    return getReferencedBlobHashesAllAccountsInDb(
      this.db,
      exceptCloudDocId ? { workspace: this.scope, id: exceptCloudDocId } : undefined,
    );
  }
  isBlobReferencedByCloudSyncDoc(hash: string): boolean {
    return isBlobReferencedByCloudSyncDocInDb(this.db, this.scope, hash);
  }
  listCloudSyncDocsWithAssets(): LocalDocument[] {
    return listCloudSyncDocsWithAssetsInDb(this.db, this.scope);
  }
  getAuthSession(): DesktopAuthSession | null {
    return this.kv.getAuthSession();
  }
  requireAuthSession(): DesktopAuthSession {
    const session = this.getAuthSession();
    if (!session) throwAppError('UNAUTHORIZED', '请先登录再使用工作区');
    return session;
  }
  setAuthSession(session: DesktopAuthSession | null): void {
    const previous = this.getAuthSession();
    this.kv.setAuthSession(session);
    if (previous?.user.id !== session?.user.id || previous?.serverUrl !== session?.serverUrl) {
      const stale = this.workspace;
      this.workspace = new AbortController();
      stale.abort();
      this.onWorkspaceChange?.();
    }
  }
  getDeviceIdForEmail(email: string, serverUrl: string): string | null {
    return this.kv.getDeviceIdForEmail(email, serverUrl);
  }
  setDeviceIdForEmail(email: string, deviceId: string, serverUrl: string): void {
    this.kv.setDeviceIdForEmail(email, deviceId, serverUrl);
  }
  getSyncCursor(): number {
    const session = this.kv.getAuthSession();
    return session ? this.kv.getSyncCursor(session.user.id, session.serverUrl) : 0;
  }
  setSyncCursor(cursor: number): void {
    const session = this.requireAuthSession();
    this.kv.setSyncCursor(cursor, session.user.id, session.serverUrl);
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
  deleteKv(key: string): void {
    this.kv.deleteKv(key);
  }
  getDatabase(): DatabaseSync {
    return this.db;
  }
}
