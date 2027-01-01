import type { LoggerPort } from '@clipopo/core';
import {
  throwAppError,
  type VideoAnalysisInput,
  AppException,
  createAppError,
  toAppException,
  type JobAiRequest,
} from '@clipopo/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { failStep, releaseExpired, reserve, settle } from '../credits/ledger.js';
import type { ServerDb } from '../db/client.js';
import { creditLedger } from '../db/schema.js';
import type { AiConfig } from '../env.js';
import type { DashScope } from './dashscope.js';
import { processAnalyses } from './video-worker.js';
import { planVideo } from './video-plan.js';
import type { AnalysisRun } from './video-run.js';
import { costFor } from './input.js';

const timeoutError = () =>
  toAppException(
    createAppError('INTERNAL_ERROR', '云端处理超时，已退回本步预留。', { retryable: true }),
  );
const cancelError = () => toAppException(createAppError('CONFLICT', '该步骤已中止。'));

export class JobAiGateway {
  private stopping = false;
  private readonly active = new Map<string, { jobId: string; controller: AbortController }>();
  constructor(
    private readonly db: ServerDb,
    private readonly config: AiConfig,
    private readonly provider: DashScope,
    private readonly clock: () => Date = () => new Date(),
    private readonly timeoutMs = 10 * 60 * 1000,
  ) {}

  cancel(jobId: string) {
    for (const task of this.active.values())
      if (task.jobId === jobId) task.controller.abort(cancelError());
  }

  plan(userId: string, input: VideoAnalysisInput, maxCredits?: number) {
    return planVideo(this.db, this.config, userId, input, this.clock(), maxCredits);
  }
  processVideos() {
    return processAnalyses(this.db, this.config, this.clock, (run, step) =>
      this.execute(run.userId, run.jobId, step, run),
    );
  }

  async run(userId: string, jobId: string, input: JobAiRequest) {
    if (jobId.startsWith('analysis-'))
      throwAppError('FORBIDDEN', '视频分析任务只能按确认的材料执行。');
    return this.execute(userId, jobId, input);
  }
  private async execute(
    userId: string,
    jobId: string,
    input: JobAiRequest,
    analysis?: AnalysisRun,
  ) {
    if (this.stopping) throw cancelError();
    const now = this.clock();
    const deadline = new Date(now.getTime() + this.timeoutMs);
    const hold = await reserve(this.db, {
      userId,
      jobId,
      input,
      config: this.config,
      now,
      deadline,
      analysis,
    });
    if ('cached' in hold) return hold.cached;
    const { entry, step } = hold;
    const controller = new AbortController();
    const { signal } = controller;
    this.active.set(entry.attemptId, { jobId, controller });
    const timeout = setTimeout(
      () => controller.abort(timeoutError()),
      Math.max(0, deadline.getTime() - this.clock().getTime()),
    );
    try {
      if (this.stopping) throw cancelError();
      const stopped = new Promise<never>((_, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(signal.reason instanceof AppException ? signal.reason : cancelError()),
          { once: true },
        );
      });
      const { result, usage } = await Promise.race([this.provider.execute(step, signal), stopped]);
      const checkpoint = { jobId, mediaId: input.mediaId, ...result };
      const cost = Math.min(entry.estimated, costFor(step.kind, usage, this.config));
      await settle(this.db, entry, checkpoint, usage, cost, this.clock, analysis);
      return checkpoint;
    } catch (error) {
      const failure =
        this.clock() >= deadline
          ? timeoutError()
          : error instanceof AppException
            ? error
            : toAppException(createAppError('INTERNAL_ERROR', '处理云端步骤时发生错误。'));
      await failStep(this.db, entry, failure.message, this.clock(), failure.code);
      if (!(error instanceof AppException)) throw error;
      throw failure;
    } finally {
      clearTimeout(timeout);
      this.active.delete(entry.attemptId);
    }
  }

  // Also stop local network calls if a different server instance accepted the cancellation.
  private async sweep() {
    await releaseExpired(this.db, this.clock());
    const attempts = [...this.active.keys()];
    if (!attempts.length) return;
    const rows = await this.db
      .select({ id: creditLedger.attemptId })
      .from(creditLedger)
      .where(and(eq(creditLedger.state, 'reserved'), inArray(creditLedger.attemptId, attempts)));
    const live = new Set(rows.map((row) => row.id));
    for (const id of attempts)
      if (!live.has(id)) this.active.get(id)?.controller.abort(cancelError());
  }

  start(logger: LoggerPort) {
    let running: Promise<void> | undefined;
    const tick = () => {
      if (running) return;
      running = this.sweep()
        .catch((error) => logger.error('Failed to reconcile AI reservations', { error }))
        .finally(() => {
          running = undefined;
        });
    };
    let videos: Promise<void> | undefined;
    const tickVideos = () => {
      if (videos) return;
      videos = this.processVideos()
        .catch((error) => logger.error('Video analysis failed', { error }))
        .finally(() => {
          videos = undefined;
        });
    };
    tickVideos();
    const videoTimer = setInterval(tickVideos, 1500);
    videoTimer.unref();
    tick();
    const timer = setInterval(tick, 5000);
    timer.unref();
    return async () => {
      this.stopping = true;
      clearInterval(timer);
      clearInterval(videoTimer);
      for (const task of this.active.values())
        task.controller.abort(
          toAppException(
            createAppError('INTERNAL_ERROR', '服务器已停止，已退回本步预留。', { retryable: true }),
          ),
        );
      await Promise.all([running, videos]);
    };
  }
}
