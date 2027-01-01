import { createHash, randomUUID } from 'node:crypto';
import {
  AppException,
  checkpointStepKey,
  throwAppError,
  type JobAiResponse,
  type AppErrorCode,
  type JobAiRequest,
  type JobCredits,
} from '@clipopo/shared';
import { and, eq, lte, sql } from 'drizzle-orm';
import { prepareStep, type PreparedStep } from '../ai/input.js';
import type { ServerDb } from '../db/client.js';
import { clipJobCheckpoints, clipJobs, creditAccounts, creditLedger } from '../db/schema.js';
import type { AiConfig } from '../env.js';
import { currentRun, verifiedSource, type AnalysisRun } from '../ai/video-run.js';
import { lockUserRow, type DbTransaction } from '../repositories/pg-document-helpers.js';

const jobCredits = sql<JobCredits | null>`(
  select json_strip_nulls(json_build_object('estimated', sum(estimated),
    'activeService', max(service) filter (where state = 'reserved'),
    'reserved', sum(case when state = 'reserved' then estimated else 0 end),
    'consumed', sum(consumed)))
  from credit_ledger where job_id = ${clipJobs.id} having count(*) > 0
)`;

export const jobWithCredits = {
  columns: { cleanedResult: false, leaseId: false },
  extras: { credits: jobCredits.as('credits') },
} as const;

type Entry = typeof creditLedger.$inferSelect;
type Result = JobAiResponse['checkpoint'];
type Reservation = { entry: Entry; step: PreparedStep } | { cached: Result };

const entryKey = (jobId: string, stepKey: string) =>
  and(eq(creditLedger.jobId, jobId), eq(creditLedger.stepKey, stepKey));

async function lockJob(tx: DbTransaction, userId: string, jobId: string) {
  const [job] = await tx
    .select({
      status: clipJobs.status,
      pool: clipJobs.pool,
      failedStage: clipJobs.failedStage,
      fromPage: sql<boolean>`${clipJobs.cleanedResult} is not null`,
    })
    .from(clipJobs)
    .where(and(eq(clipJobs.id, jobId), eq(clipJobs.userId, userId)))
    .for('update');
  if (!job) throwAppError('NOT_FOUND', '找不到任务。');
  if (job.pool !== 'video' || job.fromPage)
    throwAppError('FORBIDDEN', '网页采集任务不能发起视频分析。');
  return job;
}

// The account row serializes reservations across jobs. Never subtract the same hold twice.
async function checkBalance(
  tx: DbTransaction,
  userId: string,
  estimated: number,
  rules: AiConfig['rates'],
  now: Date,
  analysis?: AnalysisRun,
) {
  await tx
    .insert(creditAccounts)
    .values({
      userId,
      granted: rules.grant,
      createdAt: now,
      expiresAt: new Date(now.getTime() + rules.days * 86400000),
    })
    .onConflictDoNothing();
  const [account] = await tx
    .select()
    .from(creditAccounts)
    .where(eq(creditAccounts.userId, userId))
    .for('update');
  if (!account || account.expiresAt <= now)
    throwAppError('FORBIDDEN', '体验积分已过期，仍可阅读和导出。');
  const [used] = await tx
    .select({
      consumed:
        sql<number>`coalesce(sum(consumed) filter (where job_id = ${analysis?.jobId ?? null}),0)`.mapWith(
          Number,
        ),
      total:
        sql<number>`coalesce(sum(case when state = 'reserved' then estimated else consumed end),0)`.mapWith(
          Number,
        ),
    })
    .from(creditLedger)
    .where(eq(creditLedger.userId, userId));
  if (analysis && (used?.consumed ?? 0) + estimated > analysis.maxCredits)
    throwAppError('CONFLICT', '计费规则已更新，请重新确认。');
  if (account.granted - (used?.total ?? 0) < estimated)
    throwAppError('FORBIDDEN', '可用积分不足，仍可阅读和导出。');
}

export class InactiveJobError extends AppException {}

export async function reserve(
  db: ServerDb,
  params: {
    jobId: string;
    userId: string;
    input: JobAiRequest;
    config: AiConfig;
    now: Date;
    deadline: Date;
    analysis?: AnalysisRun | undefined;
  },
): Promise<Reservation> {
  const { jobId, userId, input, config, now, deadline, analysis } = params;
  const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const stepKey = checkpointStepKey(input);
  return db.transaction(async (tx) => {
    if (analysis) await lockUserRow(tx, userId);
    const job = await lockJob(tx, userId, jobId);
    if (analysis && (job.status !== 'queued' || !(await currentRun(tx, analysis))))
      throw new InactiveJobError({
        code: 'CONFLICT',
        message: '分析已停止或重新提交。',
        retryable: false,
      });
    const [existing] = await tx.select().from(creditLedger).where(entryKey(jobId, stepKey));
    if (existing?.state === 'settled') {
      if (existing.inputHash !== inputHash) throwAppError('CONFLICT', '该步骤已使用不同输入完成。');
      const checkpoint = await tx.query.clipJobCheckpoints.findFirst({
        where: and(eq(clipJobCheckpoints.jobId, jobId), eq(clipJobCheckpoints.stepKey, stepKey)),
      });
      const cached = checkpoint?.checkpoint;
      if (
        !cached ||
        cached.jobId !== jobId ||
        (cached.stepName !== 'transcript' && cached.stepName !== 'ai_summary') ||
        checkpointStepKey(cached) !== stepKey
      )
        throwAppError('INTERNAL_ERROR', '已结算步骤缺少对应结果。');
      return { cached };
    }
    const retry =
      !jobId.startsWith('analysis-') &&
      existing?.state === 'released' &&
      job.status === 'failed' &&
      job.failedStage === input.stepName;
    if (
      existing?.state === 'reserved' ||
      (!retry && !['queued', 'leased', 'capturing'].includes(job.status))
    )
      throw new InactiveJobError({
        code: 'CONFLICT',
        message: '任务已结束或正在处理其他步骤。',
        retryable: false,
      });
    if (analysis) await verifiedSource(tx, analysis);
    const step = await prepareStep(tx, userId, jobId, input, config);
    const { estimated } = step;
    await checkBalance(tx, userId, estimated, config.rates, now, analysis);
    const entry: Entry = {
      jobId,
      userId,
      stepKey,
      inputHash,
      estimated,
      deadline,
      attemptId: randomUUID(),
      service: step.kind,
      state: 'reserved',
      consumed: 0,
      usage: null,
      createdAt: now,
      updatedAt: now,
    };
    await tx
      .insert(creditLedger)
      .values(entry)
      .onConflictDoUpdate({
        target: [creditLedger.jobId, creditLedger.stepKey],
        set: entry,
      });
    await tx
      .update(clipJobs)
      .set({
        status: 'processing_ai',
        updatedAt: now,
        leaseId: null,
        leaseOwnerId: null,
        leaseExpiresAt: null,
        errorCode: null,
        failedStage: null,
        errorMessage: null,
      })
      .where(eq(clipJobs.id, jobId));
    return { entry, step };
  });
}

export async function settle(
  db: ServerDb,
  entry: Entry,
  checkpoint: Result,
  usage: number,
  cost: number,
  clock: () => Date,
  analysis?: AnalysisRun,
) {
  const { jobId, stepKey, userId, attemptId } = entry;
  if (checkpoint.jobId !== jobId || checkpointStepKey(checkpoint) !== stepKey)
    throwAppError('CONFLICT', '结果与预留步骤不一致。');
  return db.transaction(async (tx) => {
    if (analysis) await lockUserRow(tx, userId);
    const job = await lockJob(tx, userId, jobId);
    if (analysis) {
      if (!(await currentRun(tx, analysis))) throwAppError('CONFLICT', '分析已重新提交。');
      await verifiedSource(tx, analysis);
    }
    const now = clock();
    if (job.status !== 'processing_ai' || now >= entry.deadline)
      throwAppError('CONFLICT', '步骤已中止或超时。');
    const [paid] = await tx
      .update(creditLedger)
      .set({ state: 'settled', usage, consumed: cost, updatedAt: now })
      .where(
        and(
          entryKey(jobId, stepKey),
          eq(creditLedger.state, 'reserved'),
          eq(creditLedger.attemptId, attemptId),
        ),
      )
      .returning({ id: creditLedger.jobId });
    if (!paid) throwAppError('CONFLICT', '这次预留已失效。');
    await tx.insert(clipJobCheckpoints).values({
      jobId,
      stepKey,
      checkpoint,
      mediaId: checkpoint.mediaId,
      stepName: checkpoint.stepName,
      createdAt: now,
      updatedAt: now,
    });
    await tx
      .update(clipJobs)
      .set({ status: 'queued', updatedAt: now })
      .where(eq(clipJobs.id, jobId));
  });
}

export async function release(tx: DbTransaction, jobId: string, now: Date, attemptId?: string) {
  return tx
    .update(creditLedger)
    .set({ state: 'released', updatedAt: now })
    .where(
      and(
        eq(creditLedger.jobId, jobId),
        eq(creditLedger.state, 'reserved'),
        attemptId ? eq(creditLedger.attemptId, attemptId) : undefined,
      ),
    )
    .returning({ stepKey: creditLedger.stepKey });
}

export async function failStep(
  db: ServerDb,
  entry: Entry,
  message: string,
  now: Date,
  code: AppErrorCode = 'INTERNAL_ERROR',
) {
  await db.transaction(async (tx) => {
    const job = await lockJob(tx, entry.userId, entry.jobId);
    if (job.status !== 'processing_ai') return;
    if (!(await release(tx, entry.jobId, now, entry.attemptId)).length) return;
    await tx
      .update(clipJobs)
      .set({
        status: 'failed',
        failedStage: entry.service === 'asr' ? 'transcript' : 'ai_summary',
        errorCode: code,
        errorMessage: message,
        updatedAt: now,
      })
      .where(eq(clipJobs.id, entry.jobId));
  });
}

export async function releaseExpired(db: ServerDb, now: Date) {
  const entries = await db
    .select()
    .from(creditLedger)
    .where(and(eq(creditLedger.state, 'reserved'), lte(creditLedger.deadline, now)))
    .limit(100);
  for (const entry of entries) await failStep(db, entry, '云端处理超时，已退回本步预留。', now);
}
