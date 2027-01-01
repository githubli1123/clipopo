import { randomUUID } from 'node:crypto';
import {
  isDesktopPlatform,
  throwAppError,
  type ClaimedClipJob,
  type ClipJobDto,
  type DevicePlatform,
  type ReportClipJobGateRequest,
} from '@clipopo/shared';
import { and, eq, inArray, or } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { clipJobs, devices, documents } from '../db/schema.js';
import { hasNextCascadeRunner } from '../jobs/runner-scheduler.js';
import { matchEgressPolicy } from '../jobs/url-canonicalizer.js';
import {
  assertActiveLease,
  extractRunnerKeyFromOwner,
  loadEgressPolicies,
  loadJobCheckpoints,
  reapExpiredLeases,
  toClipJobDto,
  toSchedulableJob,
} from './pg-clip-job-helpers.js';
import { allocateUserSyncSeq, lockUserRow, type DbTransaction } from './pg-document-helpers.js';
import type { RunnerClaimCaller } from './types.js';

export async function reportJobGateTx(
  db: ServerDb,
  jobId: string,
  caller: RunnerClaimCaller,
  input: ReportClipJobGateRequest,
  onlineTtlMs: number,
  now: Date,
): Promise<ClipJobDto> {
  return db.transaction(async (tx) => {
    const row = (
      await tx.select().from(clipJobs).where(eq(clipJobs.id, jobId)).for('update').limit(1)
    )[0];
    const active = assertActiveLease(row, caller, input.leaseId, now);
    const failingRunnerId = extractRunnerKeyFromOwner(active.leaseOwnerId) ?? 'unknown';
    const userDevices = await tx.select().from(devices).where(eq(devices.userId, active.userId));

    if (
      hasNextCascadeRunner({
        job: toSchedulableJob(active),
        failingRunnerId,
        gateReason: input.gateReason,
        userDevices,
        now,
        onlineTtlMs,
      })
    ) {
      const nextFailed = active.failedDeviceIds.includes(failingRunnerId)
        ? active.failedDeviceIds
        : [...active.failedDeviceIds, failingRunnerId];
      const [requeued] = await tx
        .update(clipJobs)
        .set({
          status: 'queued',
          leaseId: null,
          leaseOwnerId: null,
          leaseExpiresAt: null,
          failedDeviceIds: nextFailed,
          gateReason: input.gateReason,
          updatedAt: now,
        })
        .where(eq(clipJobs.id, active.id))
        .returning();
      return toClipJobDto(requeued!);
    }

    let stubDocId = active.docId ?? active.overwriteDocId;
    if (!stubDocId) {
      await lockUserRow(tx, active.userId);
      const nextSeq = await allocateUserSyncSeq(tx, active.userId);
      stubDocId = randomUUID();
      const stubUrl = input.finalUrl ?? active.url;
      const stubTitle = input.title ?? new URL(stubUrl).hostname;
      await tx.insert(documents).values({
        id: stubDocId,
        userId: active.userId,
        kind: 'article_clip',
        title: stubTitle,
        contentMd: `> 页面受限。请在桌面端打开这条任务，点击「去验证接管」。看到正文或视频后，返回原任务点击「继续采集」。\n\n[查看原链接](${stubUrl})`,
        folderPath: active.folderPath,
        tags: [],
        sourceUrl: active.canonicalUrl,
        author: null,
        publishedAt: null,
        clipRule: 'restricted_stub',
        wordCount: 0,
        assetHashes: [],
        mediaManifest: [],
        previousSnapshot: null,
        version: 1,
        syncSeq: nextSeq,
        lastMutationId: null,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
    }

    const [paused] = await tx
      .update(clipJobs)
      .set({
        status: 'waiting_human',
        docId: stubDocId,
        gateReason: input.gateReason,
        errorMessage: input.message ?? null,
        leaseId: null,
        leaseOwnerId: null,
        leaseExpiresAt: null,
        humanTakeover: false,
        updatedAt: now,
      })
      .where(eq(clipJobs.id, active.id))
      .returning();
    return toClipJobDto(paused!);
  });
}

export async function takeoverWaitingJobTx(
  db: ServerDb,
  userId: string,
  jobId: string,
  deviceId: string,
  humanLeaseTtlMs: number,
  now: Date,
): Promise<ClaimedClipJob> {
  return db.transaction(async (tx) => {
    const targetDev = (
      await tx
        .select()
        .from(devices)
        .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
        .for('share')
        .limit(1)
    )[0];
    if (!targetDev || !isDesktopPlatform(targetDev.platform as DevicePlatform)) {
      throwAppError('INVALID_INPUT', 'Takeover requires an active desktop device', {
        retryable: false,
      });
    }

    await reapExpiredLeases(tx, now, userId);
    const row = (
      await tx
        .select()
        .from(clipJobs)
        .where(and(eq(clipJobs.id, jobId), eq(clipJobs.userId, userId)))
        .for('update')
        .limit(1)
    )[0];
    if (!row) throwAppError('NOT_FOUND', 'Clip job not found', { retryable: false });
    if (row.status !== 'waiting_human' || row.gateReason === 'long_video') {
      throwAppError(
        'CONFLICT',
        `Job is not waiting for human verification (status: ${row.status})`,
        { retryable: false },
      );
    }

    const leaseId = randomUUID();
    const ownerId = `device:${deviceId}`;
    const expiresAt = new Date(now.getTime() + humanLeaseTtlMs);
    const [taken] = await tx
      .update(clipJobs)
      .set({
        status: 'capturing',
        targetDeviceId: deviceId,
        leaseId,
        leaseOwnerId: ownerId,
        leaseExpiresAt: expiresAt,
        humanTakeover: true,
        failedDeviceIds: row.failedDeviceIds.filter((id) => id !== deviceId),
        updatedAt: now,
      })
      .where(eq(clipJobs.id, row.id))
      .returning();

    const policies = await loadEgressPolicies(tx);
    const checkpoints = await loadJobCheckpoints(tx, taken!.id);
    return {
      job: toClipJobDto(taken!),
      lease: { jobId: taken!.id, leaseId, ownerId, expiresAt: expiresAt.toISOString() },
      egress: matchEgressPolicy(taken!.canonicalUrl, taken!.pool as 'article' | 'video', policies),
      checkpoints,
      ...(taken!.cleanedResult ? { mediaWorkList: taken!.cleanedResult.media } : {}),
    };
  });
}

export async function releaseDeviceLeasesTx(
  tx: DbTransaction,
  userId: string,
  deviceId: string,
  now: Date,
): Promise<number> {
  const ownerId = `device:${deviceId}`;
  const activeRows = await tx
    .select()
    .from(clipJobs)
    .where(
      and(
        eq(clipJobs.userId, userId),
        or(
          and(
            eq(clipJobs.leaseOwnerId, ownerId),
            inArray(clipJobs.status, ['leased', 'capturing']),
          ),
          and(eq(clipJobs.targetDeviceId, deviceId), eq(clipJobs.status, 'queued')),
        ),
      ),
    )
    .for('update');

  for (const row of activeRows) {
    const pinned = !row.humanTakeover && row.targetDeviceId === deviceId;
    const nextFailed = row.failedDeviceIds.includes(deviceId)
      ? row.failedDeviceIds
      : [...row.failedDeviceIds, deviceId];
    await tx
      .update(clipJobs)
      .set({
        status: row.humanTakeover ? 'waiting_human' : pinned ? 'failed' : 'queued',
        ...(pinned
          ? {
              errorCode: 'NOT_FOUND',
              failedStage: 'loading',
              errorMessage: '指定的电脑已移除，请重新提交。',
            }
          : {}),
        leaseId: null,
        leaseOwnerId: null,
        leaseExpiresAt: null,
        humanTakeover: false,
        ...(row.humanTakeover ? { targetDeviceId: null } : {}),
        failedDeviceIds: nextFailed,
        updatedAt: now,
      })
      .where(eq(clipJobs.id, row.id));
  }
  return activeRows.filter((row) => row.leaseOwnerId === ownerId).length;
}
