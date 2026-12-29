import { randomUUID } from 'node:crypto';
import {
  checkpointStepKey,
  classifyClipUrl,
  isDesktopPlatform,
  throwAppError,
  type AppErrorCode,
  type ClaimedClipJob,
  type CleanResult,
  type ClipJobCheckpoint,
  type ClipJobDto,
  type ClipJobLease,
  type CompleteClipJobRequest,
  type DevicePlatform,
  type ReportClipJobGateRequest,
  type SubmitClipJob,
  type SubmitClipJobResult,
} from '@clipopo/shared';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { clipJobCheckpoints, clipJobs, devices, documents } from '../db/schema.js';
import type { JobSchedulerConfig } from '../jobs/runner-scheduler.js';
import { canonicalizeClipUrl } from '../jobs/url-canonicalizer.js';
import { claimNextClipJobTx } from './pg-clip-job-claim.js';
import {
  releaseDeviceLeasesTx,
  reportJobGateTx,
  takeoverWaitingJobTx,
} from './pg-clip-job-gates.js';
import { assertActiveLease, reapExpiredLeases, toClipJobDto } from './pg-clip-job-helpers.js';
import { completeJobArticleTx, recordJobSnapshotAndClean } from './pg-clip-job-lifecycle.js';
import { lockUserRow } from './pg-document-helpers.js';
import type { ClipJobRepository, RunnerClaimCaller } from './types.js';

const ACTIVE_STATUSES = [
  'queued',
  'leased',
  'capturing',
  'processing_ai',
  'waiting_human',
] as const;

export class PgClipJobRepository implements ClipJobRepository {
  constructor(private readonly db: ServerDb) {}

  async submitJob(userId: string, input: SubmitClipJob, now: Date): Promise<SubmitClipJobResult> {
    if (input.targetRunner === 'cloud' && input.targetDeviceId) {
      throwAppError('INVALID_INPUT', 'targetDeviceId cannot be combined with targetRunner=cloud', {
        retryable: false,
      });
    }
    const canonicalUrl = canonicalizeClipUrl(input.url);
    const pool = classifyClipUrl(canonicalUrl).kind;

    return this.db.transaction(async (tx) => {
      await lockUserRow(tx, userId);
      await reapExpiredLeases(tx, now, userId);

      if (input.targetDeviceId) {
        const target = (
          await tx
            .select()
            .from(devices)
            .where(and(eq(devices.id, input.targetDeviceId), eq(devices.userId, userId)))
            .limit(1)
        )[0];
        if (!target || !isDesktopPlatform(target.platform as DevicePlatform)) {
          throwAppError('INVALID_INPUT', 'targetDeviceId must be an owned desktop device', {
            retryable: false,
          });
        }
      }

      if (!input.overwriteDocId) {
        const activeJob = (
          await tx
            .select()
            .from(clipJobs)
            .where(
              and(
                eq(clipJobs.userId, userId),
                eq(clipJobs.canonicalUrl, canonicalUrl),
                inArray(clipJobs.status, [...ACTIVE_STATUSES]),
              ),
            )
            .orderBy(asc(clipJobs.createdAt))
            .limit(1)
        )[0];
        if (activeJob) return { code: 'ACCEPTED', job: toClipJobDto(activeJob) };

        const existingDocs = await tx
          .select({ id: documents.id, clipRule: documents.clipRule })
          .from(documents)
          .where(
            and(
              eq(documents.userId, userId),
              isNull(documents.deletedAt),
              or(eq(documents.sourceUrl, input.url), eq(documents.sourceUrl, canonicalUrl)),
            ),
          );
        const existingLive = existingDocs.find((d) => d.clipRule !== 'restricted_stub');
        if (existingLive) return { code: 'DUPLICATE_BOOKMARK', docId: existingLive.id };
      } else {
        const targetDoc = (
          await tx
            .select({ id: documents.id, deletedAt: documents.deletedAt })
            .from(documents)
            .where(and(eq(documents.userId, userId), eq(documents.id, input.overwriteDocId)))
            .limit(1)
        )[0];
        if (!targetDoc) {
          throwAppError('NOT_FOUND', `Document ${input.overwriteDocId} not found for overwrite`, {
            retryable: false,
          });
        }
        if (targetDoc.deletedAt !== null) {
          throwAppError('CONFLICT', 'Cannot overwrite a deleted document; restore it first', {
            retryable: false,
          });
        }
      }

      const [created] = await tx
        .insert(clipJobs)
        .values({
          id: randomUUID(),
          userId,
          url: input.url,
          canonicalUrl,
          pool,
          targetRunner: input.targetRunner,
          targetDeviceId: input.targetDeviceId ?? null,
          overwriteDocId: input.overwriteDocId ?? null,
          folderPath: input.folderPath ?? null,
          customInstruction: input.customInstruction ?? null,
          status: 'queued',
          failedDeviceIds: [],
          degradedReasons: [],
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!created) throw new Error('Failed to create clip job');
      return { code: 'ACCEPTED', job: toClipJobDto(created) };
    });
  }

  async getJobForUser(userId: string, jobId: string): Promise<ClipJobDto | null> {
    const row = (
      await this.db
        .select()
        .from(clipJobs)
        .where(and(eq(clipJobs.id, jobId), eq(clipJobs.userId, userId)))
        .limit(1)
    )[0];
    return row ? toClipJobDto(row) : null;
  }

  async getJobForRunner(
    jobId: string,
    caller: RunnerClaimCaller,
  ): Promise<{ userId: string; job: ClipJobDto } | null> {
    const cond =
      caller.kind === 'desktop'
        ? and(eq(clipJobs.id, jobId), eq(clipJobs.userId, caller.userId))
        : eq(clipJobs.id, jobId);
    const row = (await this.db.select().from(clipJobs).where(cond).limit(1))[0];
    return row ? { userId: row.userId, job: toClipJobDto(row) } : null;
  }

  async verifyActiveLeaseOwner(
    jobId: string,
    caller: RunnerClaimCaller,
    leaseId: string,
    now: Date,
  ): Promise<{ readonly userId: string; readonly jobId: string }> {
    const row = (await this.db.select().from(clipJobs).where(eq(clipJobs.id, jobId)).limit(1))[0];
    const active = assertActiveLease(row, caller, leaseId, now);
    return { userId: active.userId, jobId: active.id };
  }

  async cancelJob(userId: string, jobId: string, now: Date): Promise<ClipJobDto> {
    return this.db.transaction(async (tx) => {
      const existing = (
        await tx
          .select()
          .from(clipJobs)
          .where(and(eq(clipJobs.id, jobId), eq(clipJobs.userId, userId)))
          .limit(1)
      )[0];
      if (!existing) throwAppError('NOT_FOUND', 'Clip job not found', { retryable: false });
      if (['completed', 'failed', 'canceled'].includes(existing.status)) {
        return toClipJobDto(existing);
      }
      const [updated] = await tx
        .update(clipJobs)
        .set({
          status: 'canceled',
          leaseId: null,
          leaseOwnerId: null,
          leaseExpiresAt: null,
          humanTakeover: false,
          updatedAt: now,
        })
        .where(eq(clipJobs.id, jobId))
        .returning();
      return toClipJobDto(updated!);
    });
  }

  claimNextJob(
    caller: RunnerClaimCaller,
    pools: readonly ('article' | 'video')[],
    config: JobSchedulerConfig,
    now: Date,
  ): Promise<ClaimedClipJob | null> {
    return claimNextClipJobTx(this.db, caller, pools, config, now);
  }

  async renewLease(
    jobId: string,
    caller: RunnerClaimCaller,
    leaseId: string,
    leaseTtlMs: number,
    now: Date,
  ): Promise<ClipJobLease> {
    return this.db.transaction(async (tx) => {
      const row = (
        await tx.select().from(clipJobs).where(eq(clipJobs.id, jobId)).for('update').limit(1)
      )[0];
      const active = assertActiveLease(row, caller, leaseId, now);
      const expiresAt = new Date(now.getTime() + leaseTtlMs);
      await tx
        .update(clipJobs)
        .set({ leaseExpiresAt: expiresAt, updatedAt: now })
        .where(eq(clipJobs.id, active.id));
      return {
        jobId: active.id,
        leaseId,
        ownerId: active.leaseOwnerId!,
        expiresAt: expiresAt.toISOString(),
      };
    });
  }

  recordSnapshotAndCleanResult(params: {
    readonly jobId: string;
    readonly caller: RunnerClaimCaller;
    readonly leaseId: string;
    readonly snapshotStorageKey: string;
    readonly cleanResult: CleanResult;
    readonly now: Date;
  }) {
    return recordJobSnapshotAndClean(this.db, params);
  }

  async saveCheckpoint(params: {
    readonly jobId: string;
    readonly caller: RunnerClaimCaller;
    readonly leaseId: string;
    readonly checkpoint: ClipJobCheckpoint;
    readonly storageKey?: string;
    readonly now: Date;
  }): Promise<void> {
    const { jobId, caller, leaseId, checkpoint, storageKey, now } = params;
    await this.db.transaction(async (tx) => {
      const row = (
        await tx.select().from(clipJobs).where(eq(clipJobs.id, jobId)).for('update').limit(1)
      )[0];
      assertActiveLease(row, caller, leaseId, now);
      if (checkpoint.jobId !== jobId) {
        throwAppError('INVALID_INPUT', 'Checkpoint jobId does not match route jobId', {
          retryable: false,
        });
      }
      const stepKey = checkpointStepKey(checkpoint);
      const mediaId = 'mediaId' in checkpoint ? checkpoint.mediaId : null;
      await tx
        .insert(clipJobCheckpoints)
        .values({
          jobId,
          stepKey,
          stepName: checkpoint.stepName,
          mediaId,
          checkpoint,
          storageKey: storageKey ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [clipJobCheckpoints.jobId, clipJobCheckpoints.stepKey],
          set: { checkpoint, storageKey: storageKey ?? null, updatedAt: now },
        });
    });
  }

  completeArticleJob(
    jobId: string,
    caller: RunnerClaimCaller,
    input: CompleteClipJobRequest,
    now: Date,
  ) {
    return completeJobArticleTx(this.db, jobId, caller, input, now);
  }

  reportGate(
    jobId: string,
    caller: RunnerClaimCaller,
    input: ReportClipJobGateRequest,
    onlineTtlMs: number,
    now: Date,
  ) {
    return reportJobGateTx(this.db, jobId, caller, input, onlineTtlMs, now);
  }

  takeoverWaitingJob(
    userId: string,
    jobId: string,
    deviceId: string,
    humanLeaseTtlMs: number,
    now: Date,
  ) {
    return takeoverWaitingJobTx(this.db, userId, jobId, deviceId, humanLeaseTtlMs, now);
  }

  async failJob(params: {
    readonly jobId: string;
    readonly caller: RunnerClaimCaller;
    readonly leaseId: string;
    readonly errorCode: AppErrorCode;
    readonly failedStage?: string;
    readonly errorMessage?: string;
    readonly now: Date;
  }): Promise<ClipJobDto> {
    const { jobId, caller, leaseId, errorCode, failedStage, errorMessage, now } = params;
    return this.db.transaction(async (tx) => {
      const row = (
        await tx.select().from(clipJobs).where(eq(clipJobs.id, jobId)).for('update').limit(1)
      )[0];
      const active = assertActiveLease(row, caller, leaseId, now);
      const [failed] = await tx
        .update(clipJobs)
        .set({
          status: 'failed',
          leaseId: null,
          leaseOwnerId: null,
          leaseExpiresAt: null,
          humanTakeover: false,
          errorCode,
          failedStage: failedStage ?? null,
          errorMessage: errorMessage ?? null,
          updatedAt: now,
        })
        .where(eq(clipJobs.id, active.id))
        .returning();
      return toClipJobDto(failed!);
    });
  }

  releaseLeasesForRevokedDevice(userId: string, deviceId: string, now: Date): Promise<number> {
    return releaseDeviceLeasesTx(this.db, userId, deviceId, now);
  }
}
