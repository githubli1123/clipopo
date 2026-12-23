import type { LoggerPort } from '@clipopo/core';
import type { BlobHash } from '@clipopo/shared';
import type { LocalStore } from '../db/local-store.js';
import type { CasBlobStore } from './cas-blob-store.js';

export const DEFAULT_BLOB_GC_GRACE_MS = 24 * 60 * 60 * 1000;

export interface BlobGcResult {
  readonly removedCount: number;
  readonly freedBytes: number;
  readonly skippedRecentCount: number;
  readonly removedTempCount?: number;
  readonly freedTempBytes?: number;
}

export async function reclaimUnreferencedBlobsNow(deps: {
  readonly localStore: Pick<LocalStore, 'getReferencedBlobHashesAllAccounts'>;
  readonly casStore: Pick<CasBlobStore, 'remove'>;
  readonly logger: LoggerPort;
  readonly hashes: readonly (string | null | undefined)[];
}): Promise<number> {
  const candidates = [
    ...new Set(deps.hashes.map((h) => h?.trim().toLowerCase() ?? '').filter((h) => h.length > 0)),
  ];
  if (candidates.length === 0) {
    return 0;
  }
  const referenced = deps.localStore.getReferencedBlobHashesAllAccounts();
  let removedCount = 0;
  for (const hash of candidates) {
    if (referenced.has(hash)) {
      continue;
    }
    const removed = await deps.casStore.remove(hash as BlobHash);
    if (removed.ok) {
      removedCount += 1;
    }
  }
  if (removedCount > 0) {
    deps.logger.info('reclaimed unreferenced blobs immediately', {
      removedCount,
      candidateCount: candidates.length,
    });
  }
  return removedCount;
}

export async function runLocalBlobGc(deps: {
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly logger: LoggerPort;
  readonly gracePeriodMs?: number;
  readonly nowMs?: number;
}): Promise<BlobGcResult> {
  const gracePeriodMs = deps.gracePeriodMs ?? DEFAULT_BLOB_GC_GRACE_MS;
  const nowMs = deps.nowMs ?? Date.now();
  const referenced = deps.localStore.getReferencedBlobHashesAllAccounts();
  const allBlobs = deps.localStore.listAllBlobs();

  let removedCount = 0;
  let freedBytes = 0;
  let skippedRecentCount = 0;

  for (const blob of allBlobs) {
    if (referenced.has(blob.hash.toLowerCase())) {
      continue;
    }
    const createdMs = Date.parse(blob.createdAt);
    if (gracePeriodMs > 0 && Number.isFinite(createdMs) && nowMs - createdMs < gracePeriodMs) {
      skippedRecentCount += 1;
      continue;
    }
    const removed = await deps.casStore.remove(blob.hash as BlobHash);
    if (removed.ok) {
      removedCount += 1;
      freedBytes += blob.byteSize;
    }
  }

  const tmpMaxAgeMs = gracePeriodMs === 0 ? 0 : Math.min(gracePeriodMs, 60 * 60 * 1000);
  const tmpSweep = await deps.casStore.cleanupStaleTempFiles(tmpMaxAgeMs, nowMs);

  const result: BlobGcResult = {
    removedCount,
    freedBytes,
    skippedRecentCount,
    ...(tmpSweep.removedCount > 0
      ? { removedTempCount: tmpSweep.removedCount, freedTempBytes: tmpSweep.freedBytes }
      : {}),
  };
  deps.logger.info('local blob GC completed', {
    removedCount: result.removedCount,
    freedBytes: result.freedBytes,
    skippedRecentCount: result.skippedRecentCount,
    removedTempCount: tmpSweep.removedCount,
    freedTempBytes: tmpSweep.freedBytes,
  });
  return result;
}
