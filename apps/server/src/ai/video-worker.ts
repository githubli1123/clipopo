import {
  AppException,
  throwAppError,
  type JobAiRequest,
  type JobAiResponse,
} from '@clipopo/shared';
import { and, eq, asc } from 'drizzle-orm';
import { InactiveJobError } from '../credits/ledger.js';
import type { ServerDb } from '../db/client.js';
import { clipJobs, clipJobCheckpoints } from '../db/schema.js';
import type { AiConfig } from '../env.js';
import { analysisSteps, remainingEstimate } from './video-plan.js';
import { commitAnalysis } from './video-result.js';
import { lockQueuedRun, type AnalysisRun } from './video-run.js';

export async function processAnalyses(
  db: ServerDb,
  config: AiConfig,
  clock: () => Date,
  execute: (run: AnalysisRun, step: JobAiRequest) => Promise<JobAiResponse['checkpoint']>,
) {
  const jobs = await db
    .select({
      jobId: clipJobs.id,
      userId: clipJobs.userId,
      checkpoint: clipJobCheckpoints.checkpoint,
      revision: clipJobCheckpoints.updatedAt,
    })
    .from(clipJobs)
    .innerJoin(clipJobCheckpoints, eq(clipJobs.id, clipJobCheckpoints.jobId))
    .where(and(eq(clipJobs.status, 'queued'), eq(clipJobCheckpoints.stepKey, 'video_analysis')))
    .orderBy(asc(clipJobs.updatedAt))
    .limit(3);
  await Promise.all(
    jobs.map(async ({ jobId, userId, checkpoint, revision }) => {
      if (checkpoint.stepName !== 'video_analysis') return;
      const run: AnalysisRun = { jobId, userId, revision, ...checkpoint.plan };
      let stage = 'preparing';
      try {
        const ready = await db.transaction(async (tx) => {
          if (!(await lockQueuedRun(tx, run))) return false;
          const { consumed, credits } = await remainingEstimate(tx, jobId, run.input, config);
          if (consumed + credits > run.maxCredits)
            throwAppError('CONFLICT', '计费规则已更新，请重新确认。');
          return true;
        });
        if (!ready) return;
        const results: JobAiResponse['checkpoint'][] = [];
        for (const step of analysisSteps(run.input)) {
          stage = step.stepName;
          results.push(await execute(run, step));
        }
        stage = 'committing';
        await commitAnalysis(db, run, results, clock());
      } catch (error) {
        if (!(error instanceof AppException)) throw error;
        // A second worker may reach the same reservation. The ledger owns the outcome.
        if (error instanceof InactiveJobError) return;
        await db.transaction(async (tx) => {
          if (!(await lockQueuedRun(tx, run))) return;
          await tx
            .update(clipJobs)
            .set({
              status: 'failed',
              failedStage: stage,
              errorCode: error.code,
              errorMessage: error.message,
              updatedAt: clock(),
            })
            .where(eq(clipJobs.id, jobId));
        });
      }
    }),
  );
}
