import {
  CoreSyncEngine,
  isCurrentSyncSession,
  type LoggerPort,
  type SyncRunSummary,
  type SyncSession,
  type SyncStatusSnapshot,
} from '@clipopo/core';
import { throwAppError, type SyncPushAck } from '@clipopo/shared';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import { toByteStream, type CasBlobStore } from '../storage/cas-blob-store.js';
import type { CloudBlobResolver } from '../storage/cloud-blob-resolver.js';
import type { CloudApiClient } from './cloud-client.js';

export type { SyncRunSummary, SyncStatusSnapshot };

export class SyncEngine {
  private readonly coreEngine: CoreSyncEngine<LocalDocument>;
  private readonly blobResolver?: CloudBlobResolver;
  private pollTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly localStore: LocalStore,
    casStore: CasBlobStore,
    private readonly mdMirror: MdMirrorService,
    cloudClient: CloudApiClient,
    private readonly logger: LoggerPort,
    options?: { readonly blobResolver?: CloudBlobResolver },
  ) {
    this.blobResolver = options?.blobResolver;
    this.coreEngine = new CoreSyncEngine({
      localStore,
      blobStore: {
        has: (hash) => casStore.has(hash),
        ingestBytes: (data, mimeType) =>
          casStore.ingest({ kind: 'byte_stream', mimeType, stream: toByteStream(data) }),
      },
      cloudClient,
      mirror: mdMirror,
      logger,
    });
  }

  getStatus(): SyncStatusSnapshot {
    return this.coreEngine.getStatus();
  }

  startPolling(intervalMs = 30_000): void {
    this.stop();
    this.pollTimer = setInterval(() => {
      void this.syncNow('poll');
    }, intervalMs);
    this.pollTimer.unref();
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async refreshAfterWrite(session: SyncSession, ack: SyncPushAck): Promise<LocalDocument> {
    const scope = this.localStore.workspaceSignal;
    const assertActive = () => {
      if (scope.aborted || !isCurrentSyncSession(this.localStore.getAuthSession(), session)) {
        throwAppError('UNAUTHORIZED', '登录状态已变更，请重新登录后同步。');
      }
    };
    assertActive();
    // A document acknowledgement cannot advance the whole account's pull cursor.
    const summary = await this.coreEngine.syncNow('write');
    assertActive();
    const doc = this.localStore.getDocument(ack.id);
    if (!doc || doc.syncSeq === undefined || doc.syncSeq < ack.syncSeq) {
      const detail = summary.error ? `（${summary.error}）` : '';
      throwAppError(
        summary.errorCode ?? 'STORAGE_IO_ERROR',
        `云端已保存，本机尚未收到最新内容，请重新同步。${detail}`,
        { retryable: true },
      );
    }
    return doc;
  }

  async syncNow(reason: string): Promise<SyncRunSummary> {
    const scope = this.localStore.workspaceSignal;
    const summary = await this.coreEngine.syncNow(reason);
    if (!scope.aborted && this.blobResolver && summary.status === 'ok') {
      try {
        await this.blobResolver.backfillMissingBlobs({
          onDocRecovered: async ({ id }) => {
            const latest = this.localStore.getDocument(id);
            if (latest && !latest.deletedAt) await this.mdMirror.syncDocument(latest);
          },
        });
      } catch (error: unknown) {
        this.logger.warn('missing blob backfill failed', { error });
      }
    }
    return summary;
  }
}
