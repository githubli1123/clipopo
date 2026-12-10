import type {
  DeviceInfo,
  DevicePlatform,
  SyncConflict,
  SyncPullResponse,
  SyncPushAck,
  SyncPushDoc,
  SyncRejected,
  SyncRevokeAck,
  SyncRevokeItem,
  UserProfile,
} from '@clipopo/shared';

export interface StoredUser extends UserProfile {
  readonly passwordHash: string;
}

export interface StoredBlobMeta {
  readonly userId: string;
  readonly hash: string;
  readonly byteSize: number;
  readonly mimeType: string;
  readonly storageKey: string;
  readonly createdAt: string;
}

export interface AuthRepository {
  findUserByEmail(email: string): Promise<StoredUser | null>;
  findUserById(id: string): Promise<StoredUser | null>;
  createUserWithDevice(input: {
    userId: string;
    email: string;
    passwordHash: string;
    deviceId: string;
    deviceName: string;
    platform: DevicePlatform;
  }): Promise<{ user: UserProfile; device: DeviceInfo }>;
  upsertDevice(input: {
    userId: string;
    deviceId: string;
    deviceName: string;
    platform: DevicePlatform;
  }): Promise<DeviceInfo>;
  touchDevice(userId: string, deviceId: string): Promise<void>;
}

export interface DocumentRepository {
  pushDoc(
    userId: string,
    doc: SyncPushDoc,
  ): Promise<
    | { readonly kind: 'synced'; readonly ack: SyncPushAck }
    | { readonly kind: 'conflict'; readonly conflict: SyncConflict }
    | { readonly kind: 'rejected'; readonly rejected: SyncRejected }
  >;
  revokeDoc(userId: string, item: SyncRevokeItem): Promise<SyncRevokeAck | null>;
  pullSince(userId: string, cursor: number, limit: number): Promise<SyncPullResponse>;
}

export interface BlobRepository {
  findExistingHashes(userId: string, hashes: readonly string[]): Promise<string[]>;
  getBlob(userId: string, hash: string): Promise<StoredBlobMeta | null>;
  upsertBlob(input: {
    userId: string;
    hash: string;
    byteSize: number;
    mimeType: string;
    storageKey: string;
  }): Promise<StoredBlobMeta>;
}

export interface ServerRepositories {
  readonly auth: AuthRepository;
  readonly documents: DocumentRepository;
  readonly blobs: BlobRepository;
}
