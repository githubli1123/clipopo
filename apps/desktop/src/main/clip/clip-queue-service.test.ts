import type { LoggerPort } from '@clipopo/core';
import { createAppError, err, ok, type AppError, type Result } from '@clipopo/shared';
import { describe, expect, it, vi } from 'vitest';
import type { ClipProgressEvent, ClipQueueUpdateEvent } from '../../shared/ipc.js';
import type { LocalDocument } from '../db/types.js';
import { ClipQueueService } from './clip-queue-service.js';

function createNoopLogger(): LoggerPort {
  const noop = (): void => {};
  return {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => createNoopLogger(),
  };
}

function makeDoc(id: string, title: string, url: string): LocalDocument {
  const now = '2026-12-21T00:00:00.000Z';
  return {
    id,
    ownerUserId: null,
    kind: 'article_clip',
    title,
    contentMd: `# ${title}`,
    folderPath: null,
    tags: [],
    sourceUrl: url,
    author: null,
    publishedAt: null,
    clipRule: 'generic',
    wordCount: 10,
    assetHashes: [],
    mediaManifest: [],
    syncPolicy: 'inherit',
    syncStatus: 'local',
    baseVersion: 0,
    localRev: 1,
    conflictOf: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

interface DeferredRun {
  readonly url: string;
  readonly onProgress?: (event: ClipProgressEvent) => void;
  readonly resolve: (value: Result<LocalDocument, AppError>) => void;
}

describe('ClipQueueService', () => {
  it('discards pending, running and late completion events on account change', async () => {
    const updates: ClipQueueUpdateEvent[] = [];
    const pending = Promise.withResolvers<Result<LocalDocument, AppError>>();
    const clipUrl = vi.fn(() => pending.promise);
    const queue = new ClipQueueService({
      clipService: { cancelActiveClip: () => true, clipUrl },
      logger: createNoopLogger(),
      onUpdate: (event) => updates.push(event),
    });
    queue.enqueue({ urls: ['https://example.com/one', 'https://example.com/two'] });
    queue.resetWorkspace();
    pending.resolve(ok(makeDoc('id', 'private', 'https://example.com/one')));
    await pending.promise;
    expect(queue.listTasks()).toEqual([]);
    expect(clipUrl).toHaveBeenCalledOnce();
    expect(updates.at(-1)).toEqual({ tasks: [] });
  });

  it('runs tasks strictly FIFO (concurrency 1), skips duplicates, propagates progress, and emits completion', async () => {
    const runs: DeferredRun[] = [];
    const updates: ClipQueueUpdateEvent[] = [];
    const cancelActiveClip = vi.fn(() => true);

    const queue = new ClipQueueService({
      clipService: {
        cancelActiveClip,
        clipUrl: (input, opts) =>
          new Promise<Result<LocalDocument, AppError>>((resolve) => {
            runs.push({ url: input.url, onProgress: opts?.onProgress, resolve });
          }),
      },
      logger: createNoopLogger(),
      onUpdate: (event) => updates.push(event),
    });

    const firstBatch = queue.enqueue({
      urls: ['https://example.com/1', 'https://example.com/2', 'https://example.com/1'],
      syncPolicy: 'local_only',
    });
    expect(firstBatch.enqueued).toHaveLength(2);
    expect(firstBatch.skippedDuplicates).toBe(1);

    // Wait a tick for pump() to invoke clipUrl for task 1 only
    await Promise.resolve();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.url).toBe('https://example.com/1');

    const snapshot = queue.listTasks();
    expect(snapshot[0]?.status).toBe('running');
    expect(snapshot[1]?.status).toBe('queued');
    expect(snapshot[1]?.queuePosition).toBe(1);
    expect(snapshot[1]?.message).toContain('前方还有 1 个任务');

    // Duplicate against active queue is skipped
    const dupRes = queue.enqueue({ urls: ['https://example.com/2'] });
    expect(dupRes.enqueued).toHaveLength(0);
    expect(dupRes.skippedDuplicates).toBe(1);

    // Progress updates task stage and message
    runs[0]?.onProgress?.({ stage: 'extracting', message: '正在提取正文...' });
    expect(queue.listTasks()[0]?.stage).toBe('extracting');
    expect(queue.listTasks()[0]?.message).toBe('正在提取正文...');

    // Finish task 1 -> emits completed and immediately starts task 2
    runs[0]?.resolve(ok(makeDoc('doc-1', 'Article One', 'https://example.com/1')));
    await new Promise((r) => setTimeout(r, 10));

    expect(updates.some((u) => u.completed?.docId === 'doc-1')).toBe(true);
    expect(runs).toHaveLength(2);
    expect(runs[1]?.url).toBe('https://example.com/2');

    // Finish task 2
    runs[1]?.resolve(ok(makeDoc('doc-2', 'Article Two', 'https://example.com/2')));
    await new Promise((r) => setTimeout(r, 10));
    expect(queue.listTasks()).toEqual([]);
  });

  it('supports canceling queued and running tasks without turning them into failed tasks', async () => {
    const runs: DeferredRun[] = [];
    const updates: ClipQueueUpdateEvent[] = [];
    const cancelActiveClip = vi.fn(() => {
      runs[0]?.resolve(err(createAppError('FORBIDDEN', '剪藏已取消', { retryable: true })));
      return true;
    });

    const queue = new ClipQueueService({
      clipService: {
        cancelActiveClip,
        clipUrl: (input, opts) =>
          new Promise<Result<LocalDocument, AppError>>((resolve) => {
            runs.push({ url: input.url, onProgress: opts?.onProgress, resolve });
          }),
      },
      logger: createNoopLogger(),
      onUpdate: (event) => updates.push(event),
    });

    const { enqueued } = queue.enqueue({
      urls: ['https://example.com/run', 'https://example.com/wait'],
    });
    await Promise.resolve();
    expect(queue.cancelTask(enqueued[1]!.id)).toBe(true);
    expect(queue.listTasks()).toHaveLength(1);

    expect(queue.cancelTask(enqueued[0]!.id)).toBe(true);
    expect(cancelActiveClip).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 10));

    expect(queue.listTasks()).toEqual([]);
    expect(updates.some((u) => u.failed !== undefined)).toBe(false);
  });

  it('retains failed tasks for retry or dismiss, and cleans up cleanly on dispose', async () => {
    let attempt = 0;
    const queue = new ClipQueueService({
      clipService: {
        cancelActiveClip: vi.fn(() => true),
        clipUrl: (input) => {
          attempt += 1;
          if (attempt === 1) {
            return Promise.resolve(
              err(createAppError('INTERNAL_ERROR', 'Network timeout', { retryable: true })),
            );
          }
          return Promise.resolve(ok(makeDoc('doc-retry', 'Recovered', input.url)));
        },
      },
      logger: createNoopLogger(),
    });

    const { enqueued } = queue.enqueue({ urls: ['https://example.com/flaky'] });
    await new Promise((r) => setTimeout(r, 15));

    const failedList = queue.listTasks();
    expect(failedList).toHaveLength(1);
    expect(failedList[0]?.status).toBe('failed');
    expect(failedList[0]?.error).toBe('Network timeout');

    // Retry starts immediately when queue is idle and clears failed task
    expect(queue.retryTask(enqueued[0]!.id)?.status).toBe('running');
    await new Promise((r) => setTimeout(r, 15));
    expect(queue.listTasks()).toEqual([]);

    // Dismiss removes queued task
    const second = queue.enqueue({ urls: ['https://example.com/fail-again'] });
    expect(second.enqueued).toHaveLength(1);
    queue.dispose();
    expect(queue.listTasks()).toEqual([]);
  });
});
