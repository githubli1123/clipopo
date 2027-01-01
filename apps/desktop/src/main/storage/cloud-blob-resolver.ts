import { workspaceKey } from '../db/workspace.js';
import type { LoggerPort } from '@clipopo/core';
import type { BlobHash } from '@clipopo/shared';
import type { LocalStore } from '../db/local-store.js';
import type { DesktopAuthSession, LocalDocument } from '../db/types.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
import { toByteStream, type CasBlobStore } from './cas-blob-store.js';
import { collectDocsByBlobHash, runBlobBackfillBatch } from './cloud-blob-backfill.js';
import {
  AsyncSemaphore,
  DEFAULT_BLOB_COOLDOWNS,
  EMPTY_BACKFILL_SUMMARY,
  mapBlobDownloadError,
  type BlobBackfillSummary,
  type BlobResolveOutcome,
  type BlobResolveSource,
  type CooldownEntry,
  type CooldownReason,
} from './cloud-blob-policy.js';

export type {
  BlobBackfillSummary,
  BlobResolveFailureReason,
  BlobResolveOutcome,
  BlobResolveSource,
  CooldownReason,
} from './cloud-blob-policy.js';

export interface CloudBlobResolverDeps {
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly cloudClient: CloudApiClient;
  readonly logger: LoggerPort;
}

export interface CloudBlobResolverOptions {
  readonly now?: () => number;
  readonly maxConcurrent?: number;
  readonly cooldownMs?: Partial<Record<CooldownReason, number>>;
}

const stale: BlobResolveOutcome = {
  ok: false,
  reason: 'unauthenticated',
  retryable: false,
  status: 404,
  message: 'Workspace changed',
};

export class CloudBlobResolver {
  private readonly now: () => number;
  private readonly semaphore: AsyncSemaphore;
  private readonly cooldownMs: Record<CooldownReason, number>;
  private readonly inFlight = new Map<string, Promise<BlobResolveOutcome>>();
  private readonly cooldowns = new Map<string, CooldownEntry>();
  private activeScopeKey: string | null = null;

  constructor(
    private readonly deps: CloudBlobResolverDeps,
    options?: CloudBlobResolverOptions,
  ) {
    this.now = options?.now ?? (() => Date.now());
    this.semaphore = new AsyncSemaphore(Math.max(1, options?.maxConcurrent ?? 4));
    this.cooldownMs = { ...DEFAULT_BLOB_COOLDOWNS, ...options?.cooldownMs };
  }

  private syncScope(session: DesktopAuthSession | null): string | null {
    const nextScope = session ? `${session.user.id}|${session.serverUrl}` : null;
    if (nextScope !== this.activeScopeKey) {
      this.cooldowns.clear();
      this.inFlight.clear();
      this.activeScopeKey = nextScope;
    }
    return nextScope;
  }

  private recordCooldown(
    scopeKey: string,
    hash: string,
    reason: CooldownReason,
    status: 404 | 503,
    retryable: boolean,
  ): number {
    const duration = this.cooldownMs[reason];
    if (this.activeScopeKey === scopeKey && duration > 0) {
      this.cooldowns.set(hash, { reason, retryable, status, untilMs: this.now() + duration });
    }
    return duration;
  }

  private getActiveCooldown(hash: string): CooldownEntry | null {
    const entry = this.cooldowns.get(hash);
    if (!entry) {
      return null;
    }
    if (entry.untilMs <= this.now()) {
      this.cooldowns.delete(hash);
      return null;
    }
    return entry;
  }

  async ensureLocal(
    hash: BlobHash,
    options?: { readonly source?: BlobResolveSource; readonly forceRetry?: boolean },
  ): Promise<BlobResolveOutcome> {
    const signal = this.deps.localStore.workspaceSignal;
    const hex = hash.toLowerCase();
    const source: BlobResolveSource = options?.source ?? 'protocol';
    const forceRetry = options?.forceRetry ?? false;

    if (await this.deps.casStore.getBlobStat(hex)) {
      return { ok: true, source: 'local', deduplicated: false };
    }

    if (signal.aborted) return stale;
    const session = this.deps.localStore.getAuthSession();
    const scopeKey = this.syncScope(session);
    if (!session || !scopeKey) {
      this.deps.logger.info('skipped cloud blob fetch', {
        hash: hex,
        source,
        reason: 'unauthenticated',
      });
      return {
        ok: false,
        reason: 'unauthenticated',
        retryable: false,
        status: 404,
        message: 'Unauthenticated',
      };
    }

    if (!this.deps.localStore.isBlobReferencedByCloudSyncDoc(hex)) {
      this.deps.logger.info('skipped cloud blob fetch', {
        hash: hex,
        source,
        reason: 'not_cloud_sync_referenced',
        userId: session.user.id,
      });
      return {
        ok: false,
        reason: 'not_cloud_sync_referenced',
        retryable: false,
        status: 404,
        message: 'Blob not referenced by cloud_sync document',
      };
    }

    const existing = this.inFlight.get(hex);
    if (existing) {
      this.deps.logger.debug('joined in-flight cloud blob fetch', { hash: hex, source });
      const joined = await existing;
      return joined.ok ? { ...joined, deduplicated: true } : joined;
    }

    if (forceRetry) {
      this.cooldowns.delete(hex);
    } else {
      const cooldown = this.getActiveCooldown(hex);
      if (cooldown) {
        this.deps.logger.info('skipped cloud blob fetch', {
          hash: hex,
          source,
          reason: 'cooldown_active',
          previousReason: cooldown.reason,
          cooldownRemainingMs: cooldown.untilMs - this.now(),
        });
        return {
          ok: false,
          reason: 'cooldown_active',
          retryable: cooldown.retryable,
          status: cooldown.status,
          message: `Cooldown active after ${cooldown.reason}`,
        };
      }
    }

    const task = this.fetchAndCache(hex, session, scopeKey, source, forceRetry);
    this.inFlight.set(hex, task);
    try {
      return await task;
    } finally {
      if (this.inFlight.get(hex) === task) {
        this.inFlight.delete(hex);
      }
    }
  }

  private async fetchAndCache(
    hex: string,
    session: DesktopAuthSession,
    scopeKey: string,
    source: BlobResolveSource,
    forceRetry: boolean,
  ): Promise<BlobResolveOutcome> {
    const signal = this.deps.localStore.workspaceSignal;
    await this.semaphore.acquire();
    const startedMs = this.now();
    try {
      if (await this.deps.casStore.getBlobStat(hex)) {
        return { ok: true, source: 'local', deduplicated: false };
      }

      this.deps.logger.info('fetching missing blob from cloud', {
        hash: hex,
        source,
        forceRetry,
        userId: session.user.id,
        serverUrl: session.serverUrl,
      });

      if (signal.aborted) return stale;
      const dlRes = await this.deps.cloudClient.downloadBlob(session, hex);
      if (signal.aborted) return stale;
      const durationMs = Math.max(0, this.now() - startedMs);
      if (!dlRes.ok) {
        const mapped = mapBlobDownloadError(dlRes.error);
        const cooldownMs = this.recordCooldown(
          scopeKey,
          hex,
          mapped.reason,
          mapped.status,
          mapped.retryable,
        );
        this.deps.logger.warn('cloud blob fetch failed', {
          hash: hex,
          source,
          errorCode: dlRes.error.code,
          reason: mapped.reason,
          retryable: mapped.retryable,
          cooldownMs,
          durationMs,
          message: dlRes.error.message,
        });
        return {
          ok: false,
          reason: mapped.reason,
          retryable: mapped.retryable,
          status: mapped.status,
          message: dlRes.error.message,
        };
      }

      const ingested = await this.deps.casStore.ingest({
        kind: 'byte_stream',
        mimeType: dlRes.value.mimeType,
        stream: toByteStream(dlRes.value.data),
      });
      if (!ingested.ok) {
        this.recordCooldown(scopeKey, hex, 'storage_error', 503, true);
        this.deps.logger.warn('failed to persist fetched cloud blob', {
          hash: hex,
          source,
          errorCode: ingested.error.code,
          durationMs,
          message: ingested.error.message,
        });
        return {
          ok: false,
          reason: 'storage_error',
          retryable: true,
          status: 503,
          message: ingested.error.message,
        };
      }

      this.cooldowns.delete(hex);
      this.deps.logger.info('cloud blob fetched and cached locally', {
        hash: hex,
        source,
        byteSize: ingested.value.byteSize,
        mimeType: ingested.value.mimeType,
        durationMs,
      });
      return { ok: true, source: 'cloud', deduplicated: false };
    } finally {
      this.semaphore.release();
    }
  }

  async backfillMissingBlobs(options?: {
    readonly limit?: number;
    readonly concurrency?: number;
    readonly onDocRecovered?: (doc: LocalDocument) => Promise<void>;
  }): Promise<BlobBackfillSummary> {
    const session = this.deps.localStore.getAuthSession();
    this.syncScope(session);
    if (!session) {
      return EMPTY_BACKFILL_SUMMARY;
    }

    const signal = this.deps.localStore.workspaceSignal;
    const docs = this.deps.localStore.listCloudSyncDocsWithAssets();
    const docsByHash = collectDocsByBlobHash(docs);
    for (const hash of docsByHash.keys()) {
      if (this.deps.localStore.getKv(workspaceKey('on-demand:' + hash, session)) === '1')
        docsByHash.delete(hash);
    }
    return runBlobBackfillBatch({
      scannedDocs: docs.length,
      limit: Math.max(1, options?.limit ?? 20),
      concurrency: Math.max(1, options?.concurrency ?? 2),
      docsByHash,
      hasLocalBlob: async (hash) => (await this.deps.casStore.getBlobStat(hash)) !== null,
      hasActiveCooldown: (hash) => this.getActiveCooldown(hash) !== null,
      ensureLocal: (hash) =>
        signal.aborted ? Promise.resolve(stale) : this.ensureLocal(hash, { source: 'backfill' }),
      onDocRecovered: async (doc) => {
        if (!signal.aborted) await options?.onDocRecovered?.(doc);
      },
      logger: this.deps.logger,
    });
  }
}
