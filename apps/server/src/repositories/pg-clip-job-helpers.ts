import {
  formatBlobUri,
  rewriteImageUrls,
  throwAppError,
  type AppErrorCode,
  type ClipJobCheckpoint,
  type ClipJobDto,
  type ClipJobGateReason,
  type JobCredits,
  type DocumentMediaItemPatch,
  type MediaAsset,
} from '@clipopo/shared';
import { and, eq, inArray, lte } from 'drizzle-orm';
import {
  clipJobCheckpoints,
  clipJobs,
  siteEgressPolicies,
  type OkCleanResult,
} from '../db/schema.js';
import type { SchedulableJob } from '../jobs/runner-scheduler.js';
import type { StoredEgressPolicy } from '../jobs/url-canonicalizer.js';
import {
  collectVerifiedDocumentHashes,
  mergeMediaItemWithCloudVerification,
  type DbTransaction,
} from './pg-document-helpers.js';
import type { RunnerClaimCaller } from './types.js';

export type ClipJobRow = typeof clipJobs.$inferSelect;

export function toSchedulableJob(row: ClipJobRow): SchedulableJob {
  return {
    id: row.id,
    userId: row.userId,
    targetRunner: row.targetRunner as 'auto' | 'desktop' | 'cloud',
    targetDeviceId: row.targetDeviceId,
    failedDeviceIds: row.failedDeviceIds,
    updatedAt: row.updatedAt,
    createdAt: row.createdAt,
  };
}

export function callerOwnerId(caller: RunnerClaimCaller): string {
  if (caller.kind === 'desktop') {
    return `device:${caller.deviceId}`;
  }
  return caller.ownerId.startsWith('cloud:') ? caller.ownerId : `cloud:${caller.ownerId}`;
}

export function extractRunnerKeyFromOwner(ownerId: string | null): string | null {
  if (!ownerId) return null;
  if (ownerId.startsWith('device:')) return ownerId.slice('device:'.length);
  if (ownerId.startsWith('cloud:')) return 'cloud';
  return ownerId;
}

export function toClipJobDto(
  row: Omit<ClipJobRow, 'cleanedResult' | 'leaseId'> & { credits?: JobCredits | null },
): ClipJobDto {
  const base = {
    id: row.id,
    userId: row.userId,
    ...(row.id.startsWith('analysis-') ? { analysis: true } : {}),
    url: row.url,
    canonicalUrl: row.canonicalUrl,
    customInstruction: row.customInstruction,
    targetRunner: row.targetRunner as 'auto' | 'desktop' | 'cloud',
    ...(row.targetDeviceId !== null ? { targetDeviceId: row.targetDeviceId } : {}),
    ...(row.overwriteDocId !== null ? { overwriteDocId: row.overwriteDocId } : {}),
    ...(row.folderPath !== null ? { folderPath: row.folderPath } : {}),
    pool: row.pool as 'article' | 'video',
    docId: row.docId,
    ...(row.credits ? { credits: row.credits } : {}),
    ...(row.degradedReasons.length > 0 ? { degradedReasons: row.degradedReasons } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };

  if (row.status === 'leased' || row.status === 'capturing') {
    return {
      ...base,
      status: row.status,
      lease: {
        ownerId: row.leaseOwnerId ?? 'unknown',
        expiresAt: (row.leaseExpiresAt ?? row.updatedAt).toISOString(),
      },
    };
  }
  if (row.status === 'completed') {
    return { ...base, status: 'completed', docId: row.docId ?? '' };
  }
  if (row.status === 'failed') {
    return {
      ...base,
      status: 'failed',
      errorCode: (row.errorCode ?? 'INTERNAL_ERROR') as AppErrorCode,
      ...(row.failedStage ? { failedStage: row.failedStage } : {}),
      ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}),
    };
  }
  if (row.status === 'waiting_human') {
    return {
      ...base,
      status: 'waiting_human',
      ...(row.gateReason ? { gateReason: row.gateReason as ClipJobGateReason | 'long_video' } : {}),
    };
  }
  return {
    ...base,
    status: row.status as 'queued' | 'processing_ai' | 'canceled',
  };
}

export function assertActiveLease(
  row: ClipJobRow | undefined,
  caller: RunnerClaimCaller,
  leaseId: string,
  now: Date,
): ClipJobRow {
  if (!row) {
    throwAppError('NOT_FOUND', 'Clip job not found', { retryable: false });
  }
  if (caller.kind === 'desktop' && row.userId !== caller.userId) {
    throwAppError('NOT_FOUND', 'Clip job not found', { retryable: false });
  }
  if (row.status !== 'leased' && row.status !== 'capturing') {
    throwAppError('CONFLICT', `Clip job is not actively leased (status: ${row.status})`, {
      retryable: false,
    });
  }
  const ownerId = callerOwnerId(caller);
  if (!row.leaseId || row.leaseId !== leaseId || row.leaseOwnerId !== ownerId) {
    throwAppError('CONFLICT', 'Clip job lease does not match current runner', { retryable: false });
  }
  if (!row.leaseExpiresAt || row.leaseExpiresAt.getTime() <= now.getTime()) {
    throwAppError('CONFLICT', 'Clip job lease has expired', { retryable: false });
  }
  return row;
}

export async function reapExpiredLeases(
  tx: DbTransaction,
  now: Date,
  userId?: string,
): Promise<void> {
  const cond = userId
    ? and(
        eq(clipJobs.userId, userId),
        inArray(clipJobs.status, ['leased', 'capturing']),
        lte(clipJobs.leaseExpiresAt, now),
      )
    : and(inArray(clipJobs.status, ['leased', 'capturing']), lte(clipJobs.leaseExpiresAt, now));

  const expired = await tx.select().from(clipJobs).where(cond).for('update', { skipLocked: true });
  for (const row of expired) {
    if (row.humanTakeover) {
      await tx
        .update(clipJobs)
        .set({
          status: 'waiting_human',
          leaseId: null,
          leaseOwnerId: null,
          leaseExpiresAt: null,
          humanTakeover: false,
          updatedAt: now,
        })
        .where(eq(clipJobs.id, row.id));
      continue;
    }

    const failedKey = extractRunnerKeyFromOwner(row.leaseOwnerId);
    // A lost cloud worker is not a failure of the whole cloud pool.
    const nextFailed =
      row.targetDeviceId === null &&
      failedKey &&
      failedKey !== 'cloud' &&
      !row.failedDeviceIds.includes(failedKey)
        ? [...row.failedDeviceIds, failedKey]
        : row.failedDeviceIds;

    await tx
      .update(clipJobs)
      .set({
        status: 'queued',
        leaseId: null,
        leaseOwnerId: null,
        leaseExpiresAt: null,
        failedDeviceIds: nextFailed,
        updatedAt: now,
      })
      .where(eq(clipJobs.id, row.id));
  }
}

export async function loadEgressPolicies(tx: DbTransaction): Promise<StoredEgressPolicy[]> {
  const rows = await tx
    .select()
    .from(siteEgressPolicies)
    .where(eq(siteEgressPolicies.enabled, true));
  return rows.map((r) => ({
    id: r.id,
    hostPattern: r.hostPattern,
    pool: r.pool === 'video' ? 'video' : 'article',
    mode: r.mode === 'residential_proxy' ? 'residential_proxy' : 'direct',
    proxyGroup: r.proxyGroup,
    enabled: r.enabled,
  }));
}

export async function loadJobCheckpoints(
  tx: DbTransaction,
  jobId: string,
): Promise<ClipJobCheckpoint[]> {
  const rows = await tx
    .select({ checkpoint: clipJobCheckpoints.checkpoint })
    .from(clipJobCheckpoints)
    .where(eq(clipJobCheckpoints.jobId, jobId));
  return rows.map((r) => r.checkpoint);
}

export async function saveVideoRequest(
  tx: DbTransaction,
  jobId: string,
  overwriteVersion: number | null,
  now: Date,
  longConfirmed = false,
) {
  const checkpoint: ClipJobCheckpoint = {
    jobId,
    stepName: 'video_request',
    overwriteVersion,
    longConfirmed,
  };
  await tx
    .insert(clipJobCheckpoints)
    .values({
      jobId,
      stepKey: 'video_request',
      stepName: 'video_request',
      checkpoint,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [clipJobCheckpoints.jobId, clipJobCheckpoints.stepKey],
      set: { checkpoint, updatedAt: now },
    });
}

export function applyArticleMediaCompletion(params: {
  readonly cleaned: OkCleanResult;
  readonly mediaUpdates: readonly DocumentMediaItemPatch[];
  readonly verifiedCloudHashes: ReadonlySet<string>;
}): {
  readonly contentMd: string;
  readonly mediaManifest: MediaAsset[];
  readonly assetHashes: string[];
  readonly degradedReasons: string[];
} {
  const { cleaned, mediaUpdates, verifiedCloudHashes } = params;
  const patchById = new Map(mediaUpdates.map((m) => [m.mediaId, m]));
  const imageReplacements = new Map<string, string>();
  const degraded = new Set<string>();

  if (cleaned.diagnostics?.mediaReconciliation?.missing.length) {
    degraded.add('MEDIA_SLOTS_MISSING');
  }
  if (cleaned.diagnostics?.fallbackFrom) {
    degraded.add('SITE_SPEC_FALLBACK_USED');
  }

  const finalManifest = cleaned.media.map((asset) => {
    const patch = patchById.get(asset.id);
    const updated = patch
      ? mergeMediaItemWithCloudVerification(asset, patch, verifiedCloudHashes)
      : asset;
    if (updated.kind === 'image' && updated.blobHash && verifiedCloudHashes.has(updated.blobHash)) {
      imageReplacements.set(updated.sourceUrl, formatBlobUri(updated.blobHash));
    }
    if (updated.status === 'failed' || updated.archiveState === 'failed') {
      degraded.add('MEDIA_ARCHIVE_FAILED');
    }
    return updated;
  });

  const contentMd = rewriteImageUrls(cleaned.markdown, imageReplacements);
  const allHashes = collectVerifiedDocumentHashes([], contentMd, finalManifest).filter((h) =>
    verifiedCloudHashes.has(h),
  );

  return {
    contentMd,
    mediaManifest: finalManifest,
    assetHashes: allHashes,
    degradedReasons: [...degraded],
  };
}
