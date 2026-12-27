import {
  CoreSyncEngine,
  type LoggerPort,
  type SyncBlobStorePort,
  type SyncRunSummary,
  type SyncStatusSnapshot,
} from '@clipopo/core';
import type { LocalStore } from '../db/local-store.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import { toByteStream, type CasBlobStore } from '../storage/cas-blob-store.js';
import type { CloudBlobResolver } from '../storage/cloud-blob-resolver.js';
import type { CloudApiClient } from './cloud-client.js';

export type { SyncRunSummary, SyncStatusSnapshot };

export class SyncEngine {
  private readonly coreEngine: CoreSyncEngine;
  private readonly blobResolver?: CloudBlobResolver;
  private debounceTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly localStore: LocalStore,
    casStore: CasBlobStore,
    private readonly mdMirror: MdMirrorService,
    cloudClient: CloudApiClient,
    private readonly logger: LoggerPort,
    options?: {
      readonly maxCloudBlobBytes?: number;
      readonly blobResolver?: CloudBlobResolver;
    },
  ) {
    this.blobResolver = options?.blobResolver;
    const blobStore: SyncBlobStorePort = {
      has: (hash) => casStore.has(hash),
      getBlobSize: (hash) => casStore.getBlobSize(hash),
      readBytes: (hash) => casStore.readBytes(hash),
      ingestBytes: (data, mimeType) =>
        casStore.ingest({
          kind: 'byte_stream',
          mimeType,
          stream: toByteStream(data),
        }),
    };

    this.coreEngine = new CoreSyncEngine({
      localStore,
      blobStore,
      cloudClient,
      mirror: mdMirror,
      logger,
      maxCloudBlobBytes: options?.maxCloudBlobBytes,
    });
  }

  getStatus(): SyncStatusSnapshot {
    return this.coreEngine.getStatus();
  }

  schedulePush(delayMs = 500): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow('local_change');
    }, delayMs);
    this.debounceTimer.unref();
  }

  startPolling(intervalMs = 30_000): void {
    this.stop();
    this.pollTimer = setInterval(() => {
      void this.syncNow('poll');
    }, intervalMs);
    this.pollTimer.unref();
  }

  stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async syncNow(reason: string): Promise<SyncRunSummary> {
    const scope = this.localStore.workspaceSignal;
    const summary = await this.coreEngine.syncNow(reason);
    if (
      !scope.aborted &&
      this.blobResolver &&
      summary.errorCode !== 'UNAUTHORIZED' &&
      this.localStore.getAuthSession() !== null
    ) {
      try {
        await this.blobResolver.backfillMissingBlobs({
          onDocRecovered: (doc) => this.mdMirror.syncDocument(doc),
        });
      } catch (error: unknown) {
        this.logger.warn('missing blob backfill failed', { error });
      }
    }
    return summary;
  }
}
