import type { LoggerPort } from '@clipopo/core';
import { AppException, createAppError, toAppException, type JobAiRequest } from '@clipopo/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { failStep, releaseExpired, reserve, settle } from '../credits/ledger.js';
import type { ServerDb } from '../db/client.js';
import { creditLedger } from '../db/schema.js';
import type { AiConfig } from '../env.js';
import type { DashScope } from './dashscope.js';
import { costFor } from './input.js';

const timeoutError = () =>
  toAppException(
    createAppError('INTERNAL_ERROR', '云端处理超时，已退回本步预留。', { retryable: true }),
  );
const cancelError = () => toAppException(createAppError('CONFLICT', '该步骤已中止。'));

export class JobAiGateway {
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

  async run(userId: string, jobId: string, input: JobAiRequest) {
    const now = this.clock();
    const deadline = new Date(now.getTime() + this.timeoutMs);
    const hold = await reserve(this.db, {
      userId,
      jobId,
      input,
      config: this.config,
      now,
      deadline,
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
      await settle(this.db, entry, checkpoint, usage, cost, this.clock);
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
    tick();
    const timer = setInterval(tick, 5000);
    timer.unref();
    return async () => {
      clearInterval(timer);
      for (const task of this.active.values())
        task.controller.abort(
          toAppException(
            createAppError('INTERNAL_ERROR', '服务器已停止，已退回本步预留。', { retryable: true }),
          ),
        );
      await running;
    };
  }
}
