import {
  checkpointStepKey,
  throwAppError,
  type AppErrorCode,
  type ClaimedClipJob,
  type CleanResult,
  type ClipJobCheckpoint,
  type ClipJobDto,
  type ClipJobLease,
  type CompleteClipJobRequest,
  type ListClipJobsQuery,
  type ListClipJobsResponse,
  type ReportClipJobGateRequest,
  type SubmitClipJob,
  type SubmitClipJobResult,
} from '@clipopo/shared';
import { and, desc, eq, lt, or } from 'drizzle-orm';
import { jobWithCredits, release } from '../credits/ledger.js';
import type { ServerDb } from '../db/client.js';
import { clipJobCheckpoints, clipJobs, devices } from '../db/schema.js';
import { hasNextCascadeRunner, type JobSchedulerConfig } from '../jobs/runner-scheduler.js';
import { confirmDuration, verifyVideoCheckpoint } from './pg-video-capture.js';
import { claimNextClipJobTx } from './pg-clip-job-claim.js';
import { reportJobGateTx, takeoverWaitingJobTx } from './pg-clip-job-gates.js';
import {
  assertActiveLease,
  reapExpiredLeases,
  toClipJobDto,
  toSchedulableJob,
} from './pg-clip-job-helpers.js';
import { completeJobTx, recordJobSnapshotAndClean } from './pg-clip-job-lifecycle.js';
import { submitClipJobTx } from './pg-clip-job-submit.js';
import type { ClipJobRepository, RunnerClaimCaller } from './types.js';

export class PgClipJobRepository implements ClipJobRepository {
  constructor(private readonly db: ServerDb) {}

  submitJob(userId: string, input: SubmitClipJob, now: Date): Promise<SubmitClipJobResult> {
    return submitClipJobTx(this.db, userId, input, now);
  }

  async listJobsForUser(
    userId: string,
    { cursor, limit }: ListClipJobsQuery,
    now: Date,
  ): Promise<ListClipJobsResponse> {
    await this.db.transaction((tx) => reapExpiredLeases(tx, now, userId));
    let beforeCursor;
    if (cursor) {
      const [anchor] = await this.db
        .select({ createdAt: clipJobs.createdAt })
        .from(clipJobs)
        .where(and(eq(clipJobs.userId, userId), eq(clipJobs.id, cursor)));
      if (!anchor) {
        throwAppError('INVALID_INPUT', 'Invalid clip job cursor', { retryable: false });
      }
      beforeCursor = or(
        lt(clipJobs.createdAt, anchor.createdAt),
        and(eq(clipJobs.createdAt, anchor.createdAt), lt(clipJobs.id, cursor)),
      );
    }
    const rows = await this.db.query.clipJobs.findMany({
      ...jobWithCredits,
      where: and(eq(clipJobs.userId, userId), beforeCursor),
      orderBy: [desc(clipJobs.createdAt), desc(clipJobs.id)],
      limit: limit + 1,
    });
    const jobs = rows.slice(0, limit).map(toClipJobDto);
    return { jobs, nextCursor: rows.length > limit ? jobs[limit - 1]!.id : null };
  }

  async getJobForUser(userId: string, jobId: string, now: Date): Promise<ClipJobDto | null> {
    await this.db.transaction((tx) => reapExpiredLeases(tx, now, userId));
    const row = await this.db.query.clipJobs.findFirst({
      ...jobWithCredits,
      where: and(eq(clipJobs.id, jobId), eq(clipJobs.userId, userId)),
    });
    return row ? toClipJobDto(row) : null;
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
      const where = and(eq(clipJobs.id, jobId), eq(clipJobs.userId, userId));
      const [existing] = await tx
        .select({ status: clipJobs.status })
        .from(clipJobs)
        .where(where)
        .for('update');
      if (!existing) throwAppError('NOT_FOUND', 'Clip job not found', { retryable: false });
      if (!['completed', 'failed', 'canceled'].includes(existing.status)) {
        await release(tx, jobId, now);
        await tx
          .update(clipJobs)
          .set({
            status: 'canceled',
            leaseId: null,
            leaseOwnerId: null,
            leaseExpiresAt: null,
            humanTakeover: false,
            updatedAt: now,
          })
          .where(where);
      }
      const row = await tx.query.clipJobs.findFirst({ ...jobWithCredits, where });
      return toClipJobDto(row!);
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
      if (active.humanTakeover) {
        throwAppError('CONFLICT', '人工验证时间不能延长，请重新接管。', { retryable: false });
      }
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
    readonly finalUrl: string;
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
      const job = assertActiveLease(row, caller, leaseId, now);
      if (checkpoint.jobId !== jobId) {
        throwAppError('INVALID_INPUT', 'Checkpoint jobId does not match route jobId', {
          retryable: false,
        });
      }
      if (checkpoint.stepName === 'video_duration' || checkpoint.stepName === 'video_capture') {
        await verifyVideoCheckpoint(tx, job, checkpoint, now);
        if (checkpoint.stepName === 'video_duration') return;
      }
      if (
        checkpoint.stepName === 'video_request' ||
        checkpoint.stepName === 'video_analysis' ||
        checkpoint.stepName === 'transcript' ||
        checkpoint.stepName === 'ai_summary'
      ) {
        throwAppError('FORBIDDEN', '转写和总结结果只能由服务端保存。');
      }
      if (checkpoint.stepName === 'audio') {
        const [done] = await tx
          .select({ key: clipJobCheckpoints.stepKey })
          .from(clipJobCheckpoints)
          .where(
            and(
              eq(clipJobCheckpoints.jobId, jobId),
              eq(clipJobCheckpoints.stepKey, 'transcript:' + checkpoint.mediaId),
            ),
          );
        if (done) throwAppError('CONFLICT', '该媒体已转写，请复用已有结果。');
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

  confirmLongVideo(userId: string, jobId: string, now: Date) {
    return confirmDuration(this.db, userId, jobId, now);
  }

  completeJob(jobId: string, caller: RunnerClaimCaller, input: CompleteClipJobRequest, now: Date) {
    return completeJobTx(this.db, jobId, caller, input, now);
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
    readonly onlineTtlMs: number;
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
      const cascade =
        caller.kind === 'desktop' &&
        !active.humanTakeover &&
        hasNextCascadeRunner({
          job: toSchedulableJob(active),
          failingRunnerId: caller.deviceId,
          userDevices: await tx.select().from(devices).where(eq(devices.userId, active.userId)),
          now,
          onlineTtlMs: params.onlineTtlMs,
        });
      const [failed] = await tx
        .update(clipJobs)
        .set({
          status: cascade ? 'queued' : 'failed',
          ...(cascade ? { failedDeviceIds: [...active.failedDeviceIds, caller.deviceId] } : {}),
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
}
