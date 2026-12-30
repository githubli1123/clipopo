import type {
  DeviceInfo,
  DocumentKind,
  EffectiveSyncPolicy,
  MediaAsset,
  SiteSpec,
  SyncPolicy,
  SyncStatus,
  UserProfile,
} from '@clipopo/shared';

export interface LocalDocument {
  readonly id: string;
  readonly ownerUserId: string | null;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly contentMd: string;
  readonly folderPath: string | null;
  readonly tags: readonly string[];
  readonly sourceUrl: string | null;
  readonly author: string | null;
  readonly publishedAt: string | null;
  readonly clipRule: string | null;
  readonly wordCount: number;
  readonly assetHashes: readonly string[];
  readonly mediaManifest: readonly MediaAsset[];
  readonly syncPolicy: SyncPolicy;
  readonly syncStatus: SyncStatus;
  readonly baseVersion: number;
  readonly syncSeq?: number;
  readonly hasPreviousSnapshot?: boolean;
  readonly localRev: number;
  readonly conflictOf: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export type LocalDocumentSummary = Omit<LocalDocument, 'contentMd' | 'mediaManifest'>;

export interface CreateLocalDocumentInput {
  readonly id?: string;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly contentMd: string;
  readonly folderPath?: string | null;
  readonly tags?: readonly string[];
  readonly sourceUrl?: string | null;
  readonly author?: string | null;
  readonly publishedAt?: string | null;
  readonly clipRule?: string | null;
  readonly wordCount?: number;
  readonly assetHashes?: readonly string[];
  readonly mediaManifest?: readonly MediaAsset[];
  readonly syncPolicy?: SyncPolicy;
}

export interface UpdateLocalDocumentPatch {
  readonly title?: string;
  readonly contentMd?: string;
  readonly folderPath?: string | null;
  readonly tags?: readonly string[];
  readonly sourceUrl?: string | null;
  readonly author?: string | null;
  readonly publishedAt?: string | null;
  readonly clipRule?: string | null;
  readonly wordCount?: number;
  readonly assetHashes?: readonly string[];
  readonly mediaManifest?: readonly MediaAsset[];
}

export interface LocalBlobMeta {
  readonly hash: string;
  readonly byteSize: number;
  readonly mimeType: string;
  readonly createdAt: string;
}

export interface DesktopAuthSession {
  readonly serverUrl: string;
  readonly accessToken: string;
  readonly user: UserProfile;
  readonly device: DeviceInfo;
}

export interface MirrorConfig {
  readonly enabled: boolean;
  readonly targetDir: string;
}

export interface CachedSiteSpecsState {
  readonly version: string;
  readonly specs: readonly SiteSpec[];
}

export type DefaultSyncPolicySetting = EffectiveSyncPolicy;
