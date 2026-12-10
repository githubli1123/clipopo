import type {
  AppError,
  BlobHash,
  CloudDocument,
  SyncPushDoc,
  SyncRevokeItem,
} from '@clipopo/shared';
import type { ClockPort, LoggerPort } from './ports.js';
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

const RULES_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

const defaultClock: ClockPort = {
  nowIso: () => new Date().toISOString(),
  nowMs: () => Date.now(),
};

class SyncAppError extends Error {
  constructor(readonly appError: AppError) {
    super(appError.message);
    this.name = 'SyncAppError';
  }
}

export interface CoreSyncEngineDeps {
  readonly localStore: SyncLocalStorePort;
  readonly blobStore: SyncBlobStorePort;
  readonly cloudClient: SyncCloudClientPort;
  readonly logger: LoggerPort;
  readonly mirror?: SyncMirrorPort;
  readonly clock?: ClockPort;
  readonly maxCloudBlobBytes?: number;
}

export class CoreSyncEngine {
  private readonly localStore: SyncLocalStorePort;
  private readonly blobStore: SyncBlobStorePort;
  private readonly cloudClient: SyncCloudClientPort;
  private readonly logger: LoggerPort;
  private readonly mirror?: SyncMirrorPort;
  private readonly clock: ClockPort;
  private readonly maxCloudBlobBytes: number;

  private activePromise: Promise<SyncRunSummary> | null = null;
  private queued = false;
  private lastRulesRefreshMs = 0;
  private statusState: 'idle' | 'syncing' | 'error' = 'idle';
  private lastSyncedAt: string | null = null;
  private lastError: string | null = null;

  constructor(deps: CoreSyncEngineDeps) {
    this.localStore = deps.localStore;
    this.blobStore = deps.blobStore;
    this.cloudClient = deps.cloudClient;
    this.logger = deps.logger;
    this.mirror = deps.mirror;
    this.clock = deps.clock ?? defaultClock;
    this.maxCloudBlobBytes = deps.maxCloudBlobBytes ?? DEFAULT_MAX_CLOUD_BLOB_BYTES;
  }

  getStatus(): SyncStatusSnapshot {
    const pendingCount =
      this.localStore.getPendingUploadDocs().length + this.localStore.getPendingRevokeDocs().length;
    return {
      state: this.statusState,
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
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
      return { status: 'unauthenticated', synced: 0, pulled: 0, conflicts: 0, revoked: 0 };
    }

    this.statusState = 'syncing';
    try {
      await this.maybeRefreshRules(session);
      const pushCounts = await this.pushPending(session);
      const pullCounts = await this.pullRemote(session);

      this.statusState = 'idle';
      this.lastSyncedAt = this.clock.nowIso();
      this.lastError = null;
      this.logger.info('sync completed', { reason, ...pushCounts, ...pullCounts });
      return {
        status: 'ok',
        synced: pushCounts.synced,
        conflicts: pushCounts.conflicts,
        revoked: pushCounts.revoked,
        pulled: pullCounts.pulled,
      };
    } catch (error: unknown) {
      if (error instanceof SyncAppError && error.appError.code === 'UNAUTHORIZED') {
        const current = this.localStore.getAuthSession();
        if (current?.accessToken === session.accessToken) {
          this.localStore.setAuthSession(null);
        }
        const expiredMessage = '登录已过期，请重新登录';
        this.statusState = 'error';
        this.lastError = expiredMessage;
        this.logger.warn('sync unauthorized; cleared expired session', { reason });
        return {
          status: 'unauthenticated',
          synced: 0,
          pulled: 0,
          conflicts: 0,
          revoked: 0,
          error: expiredMessage,
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      this.statusState = 'error';
      this.lastError = message;
      this.logger.warn('sync failed', { reason, message });
      return {
        status: 'error',
        synced: 0,
        pulled: 0,
        conflicts: 0,
        revoked: 0,
        error: message,
      };
    }
  }

  private async maybeRefreshRules(session: SyncSession): Promise<void> {
    const hasCached = Boolean(this.localStore.getCachedRules());
    if (hasCached && this.clock.nowMs() - this.lastRulesRefreshMs < RULES_REFRESH_INTERVAL_MS) {
      return;
    }
    const res = await this.cloudClient.getClipRules(session);
    if (!res.ok) {
      if (res.error.code === 'UNAUTHORIZED') {
        throw new SyncAppError(res.error);
      }
      return;
    }
    this.localStore.setCachedRules({
      version: res.value.version,
      rules: res.value.rules,
    });
    this.lastRulesRefreshMs = this.clock.nowMs();
  }

  private async uploadMissingAssets(
    session: SyncSession,
    docs: readonly SyncLocalDocument[],
  ): Promise<void> {
    const uniqueHashes = new Set<string>();
    for (const doc of docs) {
      for (const h of doc.assetHashes) {
        uniqueHashes.add(h.toLowerCase());
      }
    }
    if (uniqueHashes.size === 0) {
      return;
    }

    const eligibleHashes: string[] = [];
    for (const hash of uniqueHashes) {
      const size = await this.blobStore.getBlobSize(hash);
      if (size !== null && size > this.maxCloudBlobBytes) {
        this.logger.info('skipping large local blob upload above cloud limit', {
          hash,
          byteSize: size,
          maxCloudBlobBytes: this.maxCloudBlobBytes,
        });
        continue;
      }
      eligibleHashes.push(hash);
    }
    if (eligibleHashes.length === 0) {
      return;
    }

    const checkRes = await this.cloudClient.checkBlobs(session, eligibleHashes);
    if (!checkRes.ok) {
      throw new SyncAppError(checkRes.error);
    }

    for (const missingHash of checkRes.value.missing) {
      const localBlob = await this.blobStore.readBytes(missingHash);
      if (!localBlob) {
        continue;
      }
      const upRes = await this.cloudClient.uploadBlob(
        session,
        missingHash,
        localBlob.data,
        localBlob.mimeType,
      );
      if (!upRes.ok) {
        throw new SyncAppError(upRes.error);
      }
    }
  }

  private async ensureRemoteAssetsCached(
    session: SyncSession,
    remoteDoc: CloudDocument,
  ): Promise<void> {
    if (remoteDoc.deletedAt !== null) {
      return;
    }
    for (const hash of remoteDoc.assetHashes) {
      const existsRes = await this.blobStore.has(hash as BlobHash);
      if (existsRes.ok && existsRes.value) {
        continue;
      }
      const dlRes = await this.cloudClient.downloadBlob(session, hash);
      if (!dlRes.ok) {
        if (dlRes.error.code === 'UNAUTHORIZED') {
          throw new SyncAppError(dlRes.error);
        }
        this.logger.warn('failed to download remote blob', { hash, message: dlRes.error.message });
        continue;
      }
      await this.blobStore.ingestBytes(dlRes.value.data, dlRes.value.mimeType);
    }
  }

  private async pushPending(session: SyncSession): Promise<{
    readonly synced: number;
    readonly conflicts: number;
    readonly revoked: number;
  }> {
    const pendingDocs = this.localStore.getPendingUploadDocs();
    const pendingRevokes = this.localStore.getPendingRevokeDocs();
    if (pendingDocs.length === 0 && pendingRevokes.length === 0) {
      return { synced: 0, conflicts: 0, revoked: 0 };
    }

    const pushedRevById = new Map(pendingDocs.map((d) => [d.id, d.localRev]));
    const revokedRevById = new Map(pendingRevokes.map((d) => [d.id, d.localRev]));

    await this.uploadMissingAssets(session, pendingDocs);

    const pushDocs: SyncPushDoc[] = pendingDocs.map((d) => ({
      id: d.id,
      kind: d.kind,
      title: d.title,
      contentMd: d.contentMd,
      tags: [...d.tags],
      sourceUrl: d.sourceUrl,
      author: d.author,
      publishedAt: d.publishedAt,
      clipRule: d.clipRule,
      wordCount: d.wordCount,
      assetHashes: [...d.assetHashes],
      baseVersion: d.baseVersion,
      deleted: d.deletedAt !== null,
    }));

    const revokes: SyncRevokeItem[] = pendingRevokes.map((d) => ({
      id: d.id,
      baseVersion: d.baseVersion,
    }));

    const pushRes = await this.cloudClient.pushSync(session, {
      deviceId: session.device.id,
      docs: pushDocs,
      revokes,
    });
    if (!pushRes.ok) {
      throw new SyncAppError(pushRes.error);
    }
    if (this.localStore.getAuthSession()?.user.id !== session.user.id) {
      return { synced: 0, conflicts: 0, revoked: 0 };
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
      const localDoc = this.localStore.getDocument(conflict.id);
      if (!localDoc) {
        continue;
      }
      await this.ensureRemoteAssetsCached(session, conflict.serverDoc);
      const recorded = this.localStore.recordConflictCopy(localDoc, conflict.serverDoc);
      await this.mirror?.syncDocument(recorded.conflictDoc);
      await this.mirror?.syncDocument(recorded.updatedDoc);
    }

    for (const rev of pushRes.value.revoked) {
      if (!this.localStore.markDocRevoked(rev.id, revokedRevById.get(rev.id))) {
        this.queued = true;
      }
    }

    return {
      synced: pushRes.value.synced.length,
      conflicts: pushRes.value.conflicts.length,
      revoked: pushRes.value.revoked.length,
    };
  }

  private async pullRemote(session: SyncSession): Promise<{ readonly pulled: number }> {
    let cursor = this.localStore.getSyncCursor();
    let pulled = 0;
    let hasMore = true;

    while (hasMore) {
      const pullRes = await this.cloudClient.pullSync(session, cursor, 100);
      if (!pullRes.ok) {
        throw new SyncAppError(pullRes.error);
      }
      if (this.localStore.getAuthSession()?.user.id !== session.user.id) {
        break;
      }

      for (const remote of pullRes.value.docs) {
        await this.ensureRemoteAssetsCached(session, remote);
        const applied = this.localStore.applyRemoteDocument(remote, session.user.id);
        await this.mirror?.syncDocument(applied.doc);
        if (applied.conflictDoc) {
          await this.mirror?.syncDocument(applied.conflictDoc);
        }
        pulled += 1;
      }

      cursor = pullRes.value.nextCursor;
      this.localStore.setSyncCursor(cursor);
      hasMore = pullRes.value.hasMore;
    }

    return { pulled };
  }
}
