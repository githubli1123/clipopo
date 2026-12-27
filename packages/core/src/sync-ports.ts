import {
  MAX_CLOUD_BLOB_BYTES,
  type AppError,
  type AppErrorCode,
  type BlobCheckResponse,
  type BlobDescriptor,
  type BlobHash,
  type CleanResult,
  type CloudDocument,
  type DeviceInfo,
  type DocumentKind,
  type MediaAsset,
  type Result,
  type SiteSpec,
  type SiteSpecsResponse,
  type SyncPolicy,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  type SyncStatus,
  type UserProfile,
} from '@clipopo/shared';

export const DEFAULT_MAX_CLOUD_BLOB_BYTES = MAX_CLOUD_BLOB_BYTES;

export interface SyncSession {
  readonly serverUrl: string;
  readonly accessToken: string;
  readonly user: UserProfile;
  readonly device: DeviceInfo;
}

export interface SyncLocalDocument {
  readonly id: string;
  readonly ownerUserId: string | null;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly contentMd: string;
  readonly tags: readonly string[];
  readonly sourceUrl: string | null;
  readonly author: string | null;
  readonly publishedAt: string | null;
  readonly clipRule: string | null;
  readonly wordCount: number;
  readonly assetHashes: readonly string[];
  readonly mediaManifest?: readonly MediaAsset[];
  readonly syncPolicy: SyncPolicy;
  readonly syncStatus: SyncStatus;
  readonly baseVersion: number;
  readonly localRev: number;
  readonly conflictOf: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface SyncCachedSiteSpecs {
  readonly version: string;
  readonly specs: readonly SiteSpec[];
}

export interface SyncStatusSnapshot {
  readonly state: 'idle' | 'syncing' | 'error';
  readonly lastSyncedAt: string | null;
  readonly lastError: string | null;
  readonly lastErrorCode?: AppErrorCode | null;
  readonly pendingCount: number;
}

export interface SyncRunSummary {
  readonly status: 'ok' | 'unauthenticated' | 'error';
  readonly synced: number;
  readonly pulled: number;
  readonly conflicts: number;
  readonly revoked: number;
  readonly rejected?: number;
  readonly errorCode?: AppErrorCode;
  readonly error?: string;
}

export interface SyncConflictUpdate {
  readonly conflictDoc: SyncLocalDocument;
  readonly updatedDoc: SyncLocalDocument;
}

export interface SyncRemoteApplyResult {
  readonly doc: SyncLocalDocument;
  readonly conflictDoc?: SyncLocalDocument;
}

export interface SyncLocalStorePort {
  readonly workspaceSignal?: { readonly aborted: boolean };
  getAuthSession(): SyncSession | null;
  setAuthSession(session: SyncSession | null): void;
  getCachedSiteSpecs(): SyncCachedSiteSpecs | null;
  setCachedSiteSpecs(state: SyncCachedSiteSpecs): void;
  getPendingUploadDocs(): readonly SyncLocalDocument[];
  getPendingRevokeDocs(): readonly SyncLocalDocument[];
  getDocument(id: string): SyncLocalDocument | null;
  markDocSynced(id: string, version: number, updatedAt: string, expectedLocalRev?: number): boolean;
  markDocRevoked(id: string, expectedLocalRev?: number): boolean;
  recordConflictCopy(localDoc: SyncLocalDocument, serverDoc: CloudDocument): SyncConflictUpdate;
  applyRemoteDocument(remote: CloudDocument, ownerUserId: string): SyncRemoteApplyResult;
  getSyncCursor(): number;
  setSyncCursor(cursor: number): void;
}

export interface SyncBlobStorePort {
  has(hash: BlobHash): Promise<Result<boolean, AppError>>;
  getBlobSize(hash: string): Promise<number | null>;
  readBytes(hash: string): Promise<{ readonly data: Uint8Array; readonly mimeType: string } | null>;
  ingestBytes(data: Uint8Array, mimeType: string): Promise<Result<BlobDescriptor, AppError>>;
}

export interface SyncCloudClientPort {
  getSiteSpecs(session: SyncSession): Promise<Result<SiteSpecsResponse, AppError>>;
  checkBlobs(
    session: SyncSession,
    hashes: readonly string[],
  ): Promise<Result<BlobCheckResponse, AppError>>;
  uploadBlob(
    session: SyncSession,
    hash: string,
    data: Uint8Array,
    mimeType: string,
  ): Promise<Result<void, AppError>>;
  downloadBlob(
    session: SyncSession,
    hash: string,
  ): Promise<Result<{ readonly data: Uint8Array; readonly mimeType: string }, AppError>>;
  pushSync(
    session: SyncSession,
    body: SyncPushRequest,
  ): Promise<Result<SyncPushResponse, AppError>>;
  pullSync(
    session: SyncSession,
    cursor: number,
    limit?: number,
  ): Promise<Result<SyncPullResponse, AppError>>;
}

export interface SyncMirrorPort {
  syncDocument(doc: SyncLocalDocument): Promise<void>;
}

export type SyncCleanPreview = CleanResult;
