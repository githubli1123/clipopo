import type {
  AppError,
  AppErrorCode,
  BlobDescriptor,
  BlobHash,
  CloudDocument,
  DeviceInfo,
  Result,
  SiteSpec,
  SiteSpecsResponse,
  SyncPullResponse,
  UserProfile,
} from '@clipopo/shared';
import type { CloudBlobObject } from './ports.js';

export interface SyncSession {
  readonly serverUrl: string;
  readonly accessToken: string;
  readonly user: UserProfile;
  readonly device: DeviceInfo;
}

export interface SyncCachedSiteSpecs {
  readonly version: string;
  readonly specs: readonly SiteSpec[];
}

export interface SyncStatusSnapshot {
  readonly state: 'idle' | 'syncing' | 'error';
  readonly lastSyncedAt: string | null;
  readonly lastError: string | null;
  readonly lastErrorCode: AppErrorCode | null;
}

export interface SyncRunSummary {
  readonly status: 'ok' | 'unauthenticated' | 'error';
  readonly pulled: number;
  readonly errorCode?: AppErrorCode;
  readonly error?: string;
}

export interface SyncLocalStorePort<TDocument> {
  readonly workspaceSignal: { readonly aborted: boolean };
  getAuthSession(): SyncSession | null;
  setAuthSession(session: SyncSession | null): void;
  getCachedSiteSpecs(): SyncCachedSiteSpecs | null;
  setCachedSiteSpecs(state: SyncCachedSiteSpecs): void;
  applyRemoteDocument(
    remote: CloudDocument,
    ownerUserId: string,
  ): { readonly doc: TDocument; readonly applied: boolean };
  getSyncCursor(): number;
  setSyncCursor(cursor: number): void;
}

export interface SyncBlobStorePort {
  has(hash: BlobHash): Promise<Result<boolean, AppError>>;
  ingestBytes(data: Uint8Array, mimeType: string): Promise<Result<BlobDescriptor, AppError>>;
}

export interface SyncCloudClientPort {
  getSiteSpecs(session: SyncSession): Promise<Result<SiteSpecsResponse, AppError>>;
  downloadBlob(session: SyncSession, hash: string): Promise<Result<CloudBlobObject, AppError>>;
  pullSync(
    session: SyncSession,
    cursor: number,
    limit?: number,
  ): Promise<Result<SyncPullResponse, AppError>>;
}

export interface SyncMirrorPort<TDocument> {
  syncDocument(doc: TDocument): Promise<void>;
}
