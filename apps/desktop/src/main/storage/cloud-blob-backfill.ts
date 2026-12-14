import type { LoggerPort } from '@clipopo/core';
import type { BlobHash } from '@clipopo/shared';
import { extractBlobHashesFromMarkdown } from '../db/blob-refs.js';
import type { LocalDocument } from '../db/types.js';
import type { BlobBackfillSummary, BlobResolveOutcome } from './cloud-blob-policy.js';

export function collectDocsByBlobHash(
  docs: readonly LocalDocument[],
): Map<string, LocalDocument[]> {
  const docsByHash = new Map<string, LocalDocument[]>();
  for (const doc of docs) {
    const uniqueDocHashes = new Set<string>([
      ...doc.assetHashes.map((h) => h.toLowerCase()),
      ...extractBlobHashesFromMarkdown(doc.contentMd),
    ]);
    for (const hash of uniqueDocHashes) {
      const list = docsByHash.get(hash);
      if (list) {
        list.push(doc);
      } else {
        docsByHash.set(hash, [doc]);
      }
    }
  }
  return docsByHash;
}

export async function runBlobBackfillBatch(deps: {
  readonly scannedDocs: number;
  readonly limit: number;
  readonly concurrency: number;
  readonly docsByHash: ReadonlyMap<string, readonly LocalDocument[]>;
  readonly hasLocalBlob: (hash: string) => Promise<boolean>;
  readonly hasActiveCooldown: (hash: string) => boolean;
  readonly ensureLocal: (hash: BlobHash) => Promise<BlobResolveOutcome>;
  readonly onDocRecovered?: (doc: LocalDocument) => Promise<void>;
  readonly logger: LoggerPort;
}): Promise<BlobBackfillSummary> {
  let missingFound = 0;
  let skippedCooldown = 0;
  const queuedHashes: string[] = [];

  for (const hash of deps.docsByHash.keys()) {
    if (await deps.hasLocalBlob(hash)) {
      continue;
    }
    missingFound += 1;
    if (deps.hasActiveCooldown(hash)) {
      skippedCooldown += 1;
    } else if (queuedHashes.length < deps.limit) {
      queuedHashes.push(hash);
    }
  }

  let attempted = 0;
  let recovered = 0;
  let failed = 0;
  let cursor = 0;
  const recoveredDocs = new Map<string, LocalDocument>();

  const worker = async (): Promise<void> => {
    while (cursor < queuedHashes.length) {
      const hash = queuedHashes[cursor++];
      if (!hash) {
        continue;
      }
      attempted += 1;
      const outcome = await deps.ensureLocal(hash as BlobHash);
      if (outcome.ok) {
        recovered += 1;
        for (const doc of deps.docsByHash.get(hash) ?? []) {
          recoveredDocs.set(doc.id, doc);
        }
      } else {
        failed += 1;
      }
    }
  };

  if (queuedHashes.length > 0) {
    await Promise.all(
      Array.from({ length: Math.min(deps.concurrency, queuedHashes.length) }, () => worker()),
    );
  }

  let mirroredDocs = 0;
  if (deps.onDocRecovered) {
    for (const doc of recoveredDocs.values()) {
      try {
        await deps.onDocRecovered(doc);
        mirroredDocs += 1;
      } catch (error: unknown) {
        deps.logger.warn('failed to refresh markdown mirror after blob backfill', {
          docId: doc.id,
          error,
        });
      }
    }
  }

  const summary: BlobBackfillSummary = {
    scannedDocs: deps.scannedDocs,
    missingFound,
    attempted,
    recovered,
    skippedCooldown,
    failed,
    mirroredDocs,
  };
  if (missingFound > 0) {
    deps.logger.info('missing blob backfill completed', { ...summary });
  }
  return summary;
}
