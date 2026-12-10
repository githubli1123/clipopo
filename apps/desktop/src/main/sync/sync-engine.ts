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
import type { CloudApiClient } from './cloud-client.js';

export type { SyncRunSummary, SyncStatusSnapshot };

export class SyncEngine {
  private readonly coreEngine: CoreSyncEngine;
  private debounceTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;

  constructor(
    localStore: LocalStore,
    casStore: CasBlobStore,
    mdMirror: MdMirrorService,
    cloudClient: CloudApiClient,
    logger: LoggerPort,
    options?: { readonly maxCloudBlobBytes?: number },
  ) {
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

  syncNow(reason: string): Promise<SyncRunSummary> {
    return this.coreEngine.syncNow(reason);
  }
}
