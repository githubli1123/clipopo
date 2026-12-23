import type {
  ClipTraceRecord,
  CloudDiagnosticOutcome,
  CloudDiagnosticTaskKind,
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

export interface StoredDiagnosticReport {
  readonly id: string;
  readonly userId: string | null;
  readonly deviceId: string | null;
  readonly clientReportId: string;
  readonly fingerprint: string;
  readonly taskKind: CloudDiagnosticTaskKind;
  readonly outcome: CloudDiagnosticOutcome;
  readonly domain: string;
  readonly sanitizedUrl: string;
  readonly failedStage: string;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly degradedReasons: readonly string[];
  readonly clipRule: string | null;
  readonly platform: DevicePlatform;
  readonly appVersion: string;
  readonly traceSummary: ClipTraceRecord;
  readonly payloadHash: string | null;
  readonly payloadBytes: number;
  readonly payloadStorageKey: string | null;
  readonly occurrenceCount: number;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly createdAt: string;
}

export interface InsertDiagnosticReportInput {
  readonly id: string;
  readonly userId: string;
  readonly deviceId: string;
  readonly clientReportId: string;
  readonly fingerprint: string;
  readonly taskKind: CloudDiagnosticTaskKind;
  readonly outcome: CloudDiagnosticOutcome;
  readonly domain: string;
  readonly sanitizedUrl: string;
  readonly failedStage: string;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly degradedReasons: readonly string[];
  readonly clipRule: string | null;
  readonly platform: DevicePlatform;
  readonly appVersion: string;
  readonly traceSummary: ClipTraceRecord;
  readonly payloadHash: string | null;
  readonly payloadBytes: number;
  readonly payloadStorageKey: string | null;
  readonly occurredAt: Date;
}

export interface DiagnosticsPrunePolicy {
  readonly cutoffDate: Date;
  readonly maxReports: number;
  readonly maxTotalBytes: number;
}

export interface DiagnosticsPruneResult {
  readonly deletedReportCount: number;
  readonly orphanedStorageKeys: readonly string[];
}

export interface DiagnosticsRepository {
  findByClientReportId(
    userId: string,
    clientReportId: string,
  ): Promise<StoredDiagnosticReport | null>;
  findRecentByFingerprint(
    userId: string,
    fingerprint: string,
    since: Date,
  ): Promise<StoredDiagnosticReport | null>;
  bumpOccurrence(
    id: string,
    patch: {
      readonly lastSeenAt: Date;
      readonly errorMessage: string;
      readonly traceSummary: ClipTraceRecord;
      readonly payloadHash?: string | null;
      readonly payloadBytes?: number;
      readonly payloadStorageKey?: string | null;
    },
  ): Promise<StoredDiagnosticReport | null>;
  insertReport(input: InsertDiagnosticReportInput): Promise<StoredDiagnosticReport>;
  listReports(filter: {
    readonly outcome?: CloudDiagnosticOutcome;
    readonly domain?: string;
    readonly limit: number;
  }): Promise<StoredDiagnosticReport[]>;
  getReportById(id: string): Promise<StoredDiagnosticReport | null>;
  pruneReports(policy: DiagnosticsPrunePolicy): Promise<DiagnosticsPruneResult>;
}

export interface ServerRepositories {
  readonly auth: AuthRepository;
  readonly documents: DocumentRepository;
  readonly blobs: BlobRepository;
  readonly diagnostics: DiagnosticsRepository;
}
