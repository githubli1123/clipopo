import {
  AppException,
  SYNC_PUSH_MAX_DOCS,
  SYNC_PUSH_MAX_REVOKES,
  type AppErrorCode,
  type CloudDocument,
  type SyncPushResponse,
} from '@clipopo/shared';
import type { ClockPort, LoggerPort } from './ports.js';
import {
  cacheRemoteDocAssets,
  uploadMissingAssetsForDocs,
  type SyncAssetDeps,
} from './sync-assets.js';
import {
  buildPushBatches,
  DEFAULT_SYNC_PUSH_BATCH_SIZE,
  toSyncPushDocs,
  toSyncRevokeItems,
  type PushBatch,
} from './sync-batch.js';
import {
  DEFAULT_MAX_CLOUD_BLOB_BYTES,
  type SyncBlobStorePort,
  type SyncCloudClientPort,
  type SyncLocalDocument,
  type SyncLocalStorePort,
  type SyncMirrorPort,
  type SyncRunSummary,
  type SyncSession,
  type SyncStatusSnapshot,
} from './sync-ports.js';

const SITE_SPECS_REFRESH_INTERVAL_MS = 10 * 60 * 1000;
const ZERO_COUNTS = { synced: 0, pulled: 0, conflicts: 0, revoked: 0, rejected: 0 } as const;

const defaultClock: ClockPort = {
  nowIso: () => new Date().toISOString(),
  nowMs: () => Date.now(),
};

export interface CoreSyncEngineDeps {
  readonly localStore: SyncLocalStorePort;
  readonly blobStore: SyncBlobStorePort;
  readonly cloudClient: SyncCloudClientPort;
  readonly logger: LoggerPort;
  readonly mirror?: SyncMirrorPort;
  readonly clock?: ClockPort;
  readonly maxCloudBlobBytes?: number;
}

// The document is already committed. A failed export must not roll back sync progress.
export async function mirrorCommittedDocument(
  mirror: SyncMirrorPort | undefined,
  doc: SyncLocalDocument,
  logger: LoggerPort,
): Promise<void> {
  try {
    await mirror?.syncDocument(doc);
  } catch (error) {
    logger.warn('document saved but markdown mirror failed', { docId: doc.id, error });
  }
}

type SyncRun = ReturnType<typeof startRun>;
class SessionChanged extends Error {}

function startRun(store: SyncLocalStorePort, session: SyncSession) {
  const scope = store.workspaceSignal;
  function isActive(): boolean {
    if (scope?.aborted) return false;
    const current = store.getAuthSession();
    return (
      current?.user.id === session.user.id &&
      current.serverUrl === session.serverUrl &&
      current.device.id === session.device.id &&
      current.accessToken === session.accessToken
    );
  }
  function assertActive(): void {
    if (!isActive()) throw new SessionChanged();
  }
  return { session, isActive, assertActive };
}

export class CoreSyncEngine {
  private readonly localStore: SyncLocalStorePort;
  private readonly cloudClient: SyncCloudClientPort;
  private readonly logger: LoggerPort;
  private readonly mirror?: SyncMirrorPort;
  private readonly clock: ClockPort;
  private readonly assetDeps: SyncAssetDeps;

  private activePromise: Promise<SyncRunSummary> | null = null;
  private queued = false;
  private lastSiteSpecsRefreshMs = 0;
  private statusState: 'idle' | 'syncing' | 'error' = 'idle';
  private lastSyncedAt: string | null = null;
  private lastError: string | null = null;
  private lastErrorCode: AppErrorCode | null = null;

  constructor(deps: CoreSyncEngineDeps) {
    this.localStore = deps.localStore;
    this.cloudClient = deps.cloudClient;
    this.logger = deps.logger;
    this.mirror = deps.mirror;
    this.clock = deps.clock ?? defaultClock;
    this.assetDeps = {
      blobStore: deps.blobStore,
      cloudClient: deps.cloudClient,
      logger: deps.logger,
      maxCloudBlobBytes: deps.maxCloudBlobBytes ?? DEFAULT_MAX_CLOUD_BLOB_BYTES,
    };
  }

  getStatus(): SyncStatusSnapshot {
    const pendingCount =
      this.localStore.getPendingUploadDocs().length + this.localStore.getPendingRevokeDocs().length;
    return {
      state: this.statusState,
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
      lastErrorCode: this.lastErrorCode,
      pendingCount,
    };
  }

  async syncNow(reason: string): Promise<SyncRunSummary> {
    if (this.activePromise) {
      this.queued = true;
      return this.activePromise;
    }

    this.activePromise = this.runLoop(reason).finally(() => {
      this.activePromise = null;
    });
    return this.activePromise;
  }

  requestFollowUpSync(): void {
    this.queued = true;
  }

  private async runLoop(reason: string): Promise<SyncRunSummary> {
    let summary = await this.executeOnce(reason);
    while (this.queued) {
      this.queued = false;
      summary = await this.executeOnce('queued');
    }
    return summary;
  }

  private async executeOnce(reason: string): Promise<SyncRunSummary> {
    const session = this.localStore.getAuthSession();
    if (!session) {
      this.statusState = 'idle';
      this.lastError = null;
      this.lastErrorCode = null;
      return { status: 'unauthenticated', ...ZERO_COUNTS };
    }

    const run = startRun(this.localStore, session);
    this.statusState = 'syncing';
    try {
      await this.maybeRefreshSiteSpecs(run);
      const pushCounts = await this.pushPending(run);
      const pullCounts = await this.pullRemote(run);
      run.assertActive();

      this.statusState = 'idle';
      this.lastSyncedAt = this.clock.nowIso();
      this.lastError = null;
      this.lastErrorCode = null;
      this.logger.info('sync completed', { reason, ...pushCounts, ...pullCounts });
      return { status: 'ok', ...pushCounts, pulled: pullCounts.pulled };
    } catch (error: unknown) {
      if (error instanceof SessionChanged || !run.isActive()) {
        this.statusState = 'idle';
        this.lastError = this.lastErrorCode = null;
        return { status: 'unauthenticated', ...ZERO_COUNTS };
      }
      return this.handleSyncError(reason, error);
    }
  }

  private handleSyncError(reason: string, error: unknown): SyncRunSummary {
    if (error instanceof AppException && error.code === 'UNAUTHORIZED') {
      this.localStore.setAuthSession(null);
      this.statusState = 'error';
      this.lastError = error.message;
      this.lastErrorCode = 'UNAUTHORIZED';
      this.logger.warn('sync unauthorized; cleared expired session', { reason });
      return {
        status: 'unauthenticated',
        ...ZERO_COUNTS,
        errorCode: 'UNAUTHORIZED',
        error: error.message,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    const errorCode: AppErrorCode = error instanceof AppException ? error.code : 'INTERNAL_ERROR';
    this.statusState = 'error';
    this.lastError = message;
    this.lastErrorCode = errorCode;
    this.logger.warn('sync failed', { reason, errorCode, message });
    return { status: 'error', ...ZERO_COUNTS, errorCode, error: message };
  }

  private async maybeRefreshSiteSpecs(run: SyncRun): Promise<void> {
    const { session, assertActive } = run;
    const hasCached = Boolean(this.localStore.getCachedSiteSpecs());
    if (
      hasCached &&
      this.clock.nowMs() - this.lastSiteSpecsRefreshMs < SITE_SPECS_REFRESH_INTERVAL_MS
    ) {
      return;
    }
    const res = await this.cloudClient.getSiteSpecs(session);
    assertActive();
    if (!res.ok) {
      if (res.error.code === 'UNAUTHORIZED') {
        throw new AppException(res.error);
      }
      return;
    }
    this.localStore.setCachedSiteSpecs({ version: res.value.version, specs: res.value.specs });
    this.lastSiteSpecsRefreshMs = this.clock.nowMs();
  }

  private async pushPending(run: SyncRun): Promise<{
    readonly synced: number;
    readonly conflicts: number;
    readonly revoked: number;
    readonly rejected: number;
  }> {
    run.assertActive();
    const batches = buildPushBatches(
      this.localStore.getPendingUploadDocs(),
      this.localStore.getPendingRevokeDocs(),
      Math.min(DEFAULT_SYNC_PUSH_BATCH_SIZE, SYNC_PUSH_MAX_DOCS),
      SYNC_PUSH_MAX_REVOKES,
    );
    let synced = 0;
    let conflicts = 0;
    let revoked = 0;
    let rejected = 0;

    for (const batch of batches) {
      const res = await this.pushSingleBatch(run, batch);
      run.assertActive();
      synced += res.synced.length;
      conflicts += res.conflicts.length;
      revoked += res.revoked.length;
      rejected += (res.rejected ?? []).length;
    }

    return { synced, conflicts, revoked, rejected };
  }

  private async pushSingleBatch(run: SyncRun, batch: PushBatch): Promise<SyncPushResponse> {
    const { session, assertActive } = run;
    if ([...batch.docs, ...batch.revokes].some((doc) => doc.ownerUserId !== session.user.id)) {
      throw new SessionChanged();
    }
    const pushedRevById = new Map(batch.docs.map((d) => [d.id, d.localRev]));
    const revokedRevById = new Map(batch.revokes.map((d) => [d.id, d.localRev]));

    await uploadMissingAssetsForDocs(this.assetDeps, session, batch.docs, assertActive);
    assertActive();

    const pushRes = await this.cloudClient.pushSync(session, {
      deviceId: session.device.id,
      docs: toSyncPushDocs(batch.docs, session.device.id),
      revokes: toSyncRevokeItems(batch.revokes),
    });
    assertActive();
    if (!pushRes.ok) {
      throw new AppException(pushRes.error);
    }

    for (const ack of pushRes.value.synced) {
      if (
        !this.localStore.markDocSynced(
          ack.id,
          ack.version,
          ack.updatedAt,
          pushedRevById.get(ack.id),
        )
      ) {
        this.queued = true;
      }
    }
    for (const conflict of pushRes.value.conflicts) {
      if (conflict.id !== conflict.serverDoc.id || !pushedRevById.has(conflict.id)) {
        throw new Error('Unexpected document in sync conflict');
      }
      await this.applyRemote(run, conflict.serverDoc);
      assertActive();
    }
    for (const rev of pushRes.value.revoked) {
      if (!this.localStore.markDocRevoked(rev.id, revokedRevById.get(rev.id))) {
        this.queued = true;
      }
    }
    for (const rej of pushRes.value.rejected ?? []) {
      this.logger.warn('sync push rejected document', {
        docId: rej.id,
        reason: rej.reason,
        message: rej.message,
      });
    }
    return pushRes.value;
  }

  private async applyRemote(run: SyncRun, remote: CloudDocument): Promise<void> {
    const { session, assertActive } = run;
    if (remote.userId !== session.user.id) throw new SessionChanged();
    await cacheRemoteDocAssets(this.assetDeps, session, remote, assertActive);
    assertActive();
    const { doc, conflictDoc, needsPush } = this.localStore.applyRemoteDocument(
      remote,
      session.user.id,
    );
    if (needsPush) this.queued = true;
    if (conflictDoc) {
      await mirrorCommittedDocument(this.mirror, conflictDoc, this.logger);
      assertActive();
    }
    await mirrorCommittedDocument(this.mirror, doc, this.logger);
  }

  private async pullRemote(run: SyncRun): Promise<{ readonly pulled: number }> {
    const { session, assertActive } = run;
    assertActive();
    let cursor = this.localStore.getSyncCursor();
    let pulled = 0;
    let hasMore = true;

    while (hasMore) {
      const pullRes = await this.cloudClient.pullSync(session, cursor, 100);
      assertActive();
      if (!pullRes.ok) {
        throw new AppException(pullRes.error);
      }

      for (const remote of pullRes.value.docs) {
        await this.applyRemote(run, remote);
        assertActive();
        pulled += 1;
      }

      cursor = pullRes.value.nextCursor;
      this.localStore.setSyncCursor(cursor);
      hasMore = pullRes.value.hasMore;
    }

    return { pulled };
  }
}
