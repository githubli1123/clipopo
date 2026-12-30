import type {
  AppErrorCode,
  ClaimedClipJob,
  ClipJobCheckpoint,
  ClipJobDto,
  ClipJobLease,
  ClipTraceRecord,
  CloudDiagnosticOutcome,
  CloudDiagnosticTaskKind,
  CompleteClipJobRequest,
  DeviceInfo,
  DevicePlatform,
  DocumentMediaItemPatch,
  ListClipJobsQuery,
  ListClipJobsResponse,
  MobilePushPreference,
  PatchDocumentMetadataRequest,
  ReportClipJobGateRequest,
  RestoreDocumentsResponse,
  SubmitClipJob,
  SubmitClipJobResult,
  SyncConflict,
  SyncPullResponse,
  SyncPushAck,
  SyncPushDoc,
  SyncRejected,
  SyncRevokeAck,
  SyncRevokeItem,
  UpdateDeviceRequest,
  UserProfile,
} from '@clipopo/shared';
import type { CleanResult } from '@clipopo/shared';
import type { JobSchedulerConfig } from '../jobs/runner-scheduler.js';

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
    now?: Date;
  }): Promise<{ user: UserProfile; device: DeviceInfo }>;
  upsertDevice(input: {
    userId: string;
    deviceId: string;
    deviceName: string;
    platform: DevicePlatform;
    now?: Date;
  }): Promise<DeviceInfo>;
  touchDevice(userId: string, deviceId: string, now?: Date): Promise<DeviceInfo | null>;
  isDeviceActive(userId: string, deviceId: string): Promise<boolean>;
  listDevices(userId: string, now: Date, onlineTtlMs: number): Promise<DeviceInfo[]>;
  updateDevice(
    userId: string,
    deviceId: string,
    patch: UpdateDeviceRequest,
    now: Date,
    onlineTtlMs: number,
  ): Promise<DeviceInfo | null>;
  reorderRunnerDevices(
    userId: string,
    orderedDeviceIds: readonly string[],
    now: Date,
    onlineTtlMs: number,
  ): Promise<DeviceInfo[]>;
  revokeDevice(userId: string, deviceId: string): Promise<boolean>;
}

export interface DocumentRepository {
  pushDoc(
    userId: string,
    doc: SyncPushDoc,
    now?: Date,
  ): Promise<
    | { readonly kind: 'synced'; readonly ack: SyncPushAck }
    | { readonly kind: 'conflict'; readonly conflict: SyncConflict }
    | { readonly kind: 'rejected'; readonly rejected: SyncRejected }
  >;
  revokeDoc(userId: string, item: SyncRevokeItem, now?: Date): Promise<SyncRevokeAck | null>;
  pullSince(userId: string, cursor: number, limit: number): Promise<SyncPullResponse>;
  patchMetadata(
    userId: string,
    docId: string,
    patch: PatchDocumentMetadataRequest,
    now?: Date,
  ): Promise<SyncPushAck>;
  patchMediaByIds(
    userId: string,
    docId: string,
    items: readonly DocumentMediaItemPatch[],
    now?: Date,
  ): Promise<SyncPushAck>;
  restoreDocuments(
    userId: string,
    ids: readonly string[],
    now?: Date,
  ): Promise<RestoreDocumentsResponse>;
  rollbackSnapshot(userId: string, docId: string, now?: Date): Promise<SyncPushAck>;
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

export type RunnerClaimCaller =
  | { readonly kind: 'desktop'; readonly userId: string; readonly deviceId: string }
  | { readonly kind: 'cloud'; readonly ownerId: string };

export interface ClipJobRepository {
  submitJob(userId: string, input: SubmitClipJob, now: Date): Promise<SubmitClipJobResult>;
  listJobsForUser(userId: string, query: ListClipJobsQuery): Promise<ListClipJobsResponse>;
  getJobForUser(userId: string, jobId: string): Promise<ClipJobDto | null>;
  verifyActiveLeaseOwner(
    jobId: string,
    caller: RunnerClaimCaller,
    leaseId: string,
    now: Date,
  ): Promise<{ readonly userId: string; readonly jobId: string }>;
  cancelJob(userId: string, jobId: string, now: Date): Promise<ClipJobDto>;
  claimNextJob(
    caller: RunnerClaimCaller,
    pools: readonly ('article' | 'video')[],
    config: JobSchedulerConfig,
    now: Date,
  ): Promise<ClaimedClipJob | null>;
  renewLease(
    jobId: string,
    caller: RunnerClaimCaller,
    leaseId: string,
    leaseTtlMs: number,
    now: Date,
  ): Promise<ClipJobLease>;
  recordSnapshotAndCleanResult(params: {
    readonly jobId: string;
    readonly caller: RunnerClaimCaller;
    readonly leaseId: string;
    readonly snapshotStorageKey: string;
    readonly finalUrl: string;
    readonly cleanResult: CleanResult;
    readonly now: Date;
  }): Promise<{ readonly job: ClipJobDto; readonly ok: boolean; readonly message?: string }>;
  saveCheckpoint(params: {
    readonly jobId: string;
    readonly caller: RunnerClaimCaller;
    readonly leaseId: string;
    readonly checkpoint: ClipJobCheckpoint;
    readonly storageKey?: string;
    readonly now: Date;
  }): Promise<void>;
  completeArticleJob(
    jobId: string,
    caller: RunnerClaimCaller,
    input: CompleteClipJobRequest,
    now: Date,
  ): Promise<ClipJobDto>;
  reportGate(
    jobId: string,
    caller: RunnerClaimCaller,
    input: ReportClipJobGateRequest,
    onlineTtlMs: number,
    now: Date,
  ): Promise<ClipJobDto>;
  takeoverWaitingJob(
    userId: string,
    jobId: string,
    deviceId: string,
    humanLeaseTtlMs: number,
    now: Date,
  ): Promise<ClaimedClipJob>;
  failJob(params: {
    readonly jobId: string;
    readonly caller: RunnerClaimCaller;
    readonly leaseId: string;
    readonly errorCode: AppErrorCode;
    readonly failedStage?: string;
    readonly errorMessage?: string;
    readonly now: Date;
  }): Promise<ClipJobDto>;
  releaseLeasesForRevokedDevice(userId: string, deviceId: string, now: Date): Promise<number>;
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

export interface MobilePushRepository {
  enabled(userId: string, deviceId: string): Promise<boolean>;
  setPreference(
    userId: string,
    deviceId: string,
    expiresAt: Date,
    input: MobilePushPreference,
  ): Promise<void>;
}

export interface ServerRepositories {
  readonly mobilePush: MobilePushRepository;
  readonly auth: AuthRepository;
  readonly documents: DocumentRepository;
  readonly blobs: BlobRepository;
  readonly clipJobs: ClipJobRepository;
  readonly diagnostics: DiagnosticsRepository;
}
