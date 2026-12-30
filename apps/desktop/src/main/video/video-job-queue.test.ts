import { user } from '../sync/test-device.js';
import { workspaceKey } from '../db/workspace.js';
import type { LoggerPort } from '@clipopo/core';
import { createAppError, err, ok } from '@clipopo/shared';
import { describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { VideoQueueUpdateEvent } from '../../shared/ipc.js';
import type { LocalVideoImporter } from './local-video-importer.js';
import { VideoJobQueue } from './video-job-queue.js';
import {
  createKvVideoJobStore,
  INTERRUPTED_JOB_ERROR,
  VIDEO_JOB_QUEUE_KV_KEY,
} from './video-job-store.js';
import {
  buildCanonicalVideoSourceKey,
  normalizeLocalPathForKey,
  normalizeVideoUrlForKey,
} from './video-key-normalizer.js';

function createNoopLogger(): LoggerPort {
  const logger: LoggerPort = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    fatal: () => undefined,
    child: () => logger,
  };
  return logger;
}

function makeDoc(id: string, title: string): LocalDocument {
  return {
    id,
    ownerUserId: null,
    kind: 'video_note',
    title,
    contentMd: '',
    folderPath: null,
    tags: [],
    sourceUrl: null,
    author: null,
    publishedAt: null,
    clipRule: 'video:local',
    wordCount: 0,
    assetHashes: [],
    mediaManifest: [],
    syncStatus: 'local',
    baseVersion: 0,
    localRev: 1,
    conflictOf: null,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
    deletedAt: null,
  };
}

describe('VideoJobQueue', () => {
  it('isolates saved work and ignores late completions across account changes', async () => {
    const store = new LocalStore(':memory:', { onWorkspaceChange: () => queue.resetWorkspace() });
    const persistence = createKvVideoJobStore(store);
    const done = vi.fn();
    const blocked = Promise.withResolvers<void>();
    const importLocalFile = vi.fn<LocalVideoImporter['importLocalFile']>(async (input) => {
      await blocked.promise;
      return ok(makeDoc(input.taskId, input.filePath));
    });
    store.setKv(
      VIDEO_JOB_QUEUE_KV_KEY,
      JSON.stringify([{ id: 'old', sourceKind: 'local_file', status: 'queued', dedupeKey: 'old' }]),
    );
    const queue = new VideoJobQueue({
      localImporter: { importLocalFile },
      logger: createNoopLogger(),
      persistence,
      onJobFinished: done,
    });
    try {
      expect(queue.listJobs()).toEqual([]);
      store.setAuthSession(user('alice'));
      queue.enqueueLocalFiles({ filePaths: ['private.mp4', 'queued.mp4'] });
      const signal = importLocalFile.mock.calls[0]?.[1]?.signal;
      const date = '2026-12-01T00:00:00Z';
      store.setAuthSession({
        user: { id: 'b', email: 'b@example.com', createdAt: date },
        accessToken: 'token',
        serverUrl: 'https://example.com',
        device: {
          id: 'b1',
          userId: 'b',
          platform: 'desktop_mac',
          name: 'mac',
          lastSeenAt: date,
          createdAt: date,
        },
      });
      expect(signal?.aborted).toBe(true);
      expect(queue.listJobs()).toEqual([]);
      expect(persistence.load()).toEqual([]);
      blocked.resolve();
      await vi.waitFor(() =>
        expect(importLocalFile.mock.settledResults[0]?.type).toBe('fulfilled'),
      );
      expect(done).not.toHaveBeenCalled();
      expect(importLocalFile).toHaveBeenCalledTimes(1);
      expect(store.getKv(VIDEO_JOB_QUEUE_KV_KEY)).toContain('old');
    } finally {
      queue.dispose();
      store.close();
    }
  });
  it('never resumes guest or legacy jobs, even after retrying or restarting', () => {
    const store = new LocalStore(':memory:');
    const persistence = createKvVideoJobStore(store);
    const importLocalFile = vi.fn().mockResolvedValue(ok(makeDoc('new', 'private.mp4')));
    const jobs = ['local_only', 'inherit'].map((syncPolicy, index) => ({
      id: syncPolicy,
      dedupeKey: 'file:' + normalizeLocalPathForKey('private.mp4'),
      sourceKind: 'local_file',
      filePath: 'private.mp4',
      syncPolicy,
      status: index ? 'failed' : 'queued',
      stage: 'transcribing',
    }));
    const account = user('alice');
    const key = workspaceKey(VIDEO_JOB_QUEUE_KV_KEY, account);
    store.setKv(workspaceKey(VIDEO_JOB_QUEUE_KV_KEY, null), JSON.stringify(jobs));
    expect(persistence.load()).toEqual([]);
    store.setAuthSession(account);
    store.setKv(key, JSON.stringify(jobs));
    const queue = new VideoJobQueue({
      localImporter: { importLocalFile },
      persistence,
      logger: createNoopLogger(),
    });
    try {
      expect(queue.listJobs()).toHaveLength(2);
      for (const job of queue.listJobs()) {
        expect(job).toMatchObject({
          status: 'failed',
          stage: 'queued',
          expired: true,
        });
        expect(job.error).toContain('重新添加');
        expect(job).not.toHaveProperty('syncPolicy');
        expect(() => queue.retryJob(job.id)).toThrow();
      }
      queue.dismissJob('local_only');
      expect(store.getKv(key)).not.toContain('syncPolicy');
      queue.resetWorkspace();
      expect(() => queue.retryJob('inherit')).toThrow();
      expect(importLocalFile).not.toHaveBeenCalled();
      const added = queue.enqueueLocalFiles({ filePaths: ['private.mp4'] });
      expect(added.skippedDuplicates).toBe(0);
      expect(added.enqueued).toHaveLength(1);
      expect(importLocalFile).toHaveBeenCalledTimes(1);
    } finally {
      queue.dispose();
      store.close();
    }
  });

  it('deduplicates active paths and processes jobs sequentially in FIFO order', async () => {
    const order: string[] = [];
    const resolvers: Array<() => void> = [];
    const events: VideoQueueUpdateEvent[] = [];

    const importLocalFile = vi.fn<LocalVideoImporter['importLocalFile']>((input) => {
      order.push(input.filePath);
      return new Promise((resolve) => {
        resolvers.push(() => resolve(ok(makeDoc(input.taskId, input.filePath))));
      });
    });

    const queue = new VideoJobQueue({
      localImporter: { importLocalFile },
      logger: createNoopLogger(),
      onUpdate: (ev) => events.push(ev),
    });

    const res = queue.enqueueLocalFiles({
      filePaths: ['C:\\v\\a.mp4', 'C:\\v\\b.mp4', 'C:\\v\\a.mp4'],
    });
    expect(res.enqueued).toHaveLength(2);
    expect(res.skippedDuplicates).toBe(1);
    expect(order).toEqual(['C:\\v\\a.mp4']);

    resolvers[0]?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(['C:\\v\\a.mp4', 'C:\\v\\b.mp4']);

    resolvers[1]?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(queue.listJobs()).toEqual([]);
    expect(events.some((e) => e.completed?.title === 'C:\\v\\a.mp4')).toBe(true);
    expect(events.some((e) => e.completed?.title === 'C:\\v\\b.mp4')).toBe(true);
  });

  it('supports retry and dismiss after failure, and abort on cancel', async () => {
    let attempt = 0;
    let aborted = false;

    const importLocalFile = vi.fn<LocalVideoImporter['importLocalFile']>(async (input, opts) => {
      attempt += 1;
      if (attempt === 1) {
        return err(createAppError('INTERNAL_ERROR', 'boom'));
      }
      if (attempt === 2) {
        return ok(makeDoc(input.taskId, 'ok-retry'));
      }
      return new Promise((resolve) => {
        opts?.signal?.addEventListener('abort', () => {
          aborted = true;
          resolve(err(createAppError('FORBIDDEN', 'canceled')));
        });
      });
    });

    const queue = new VideoJobQueue({
      localImporter: { importLocalFile },
      logger: createNoopLogger(),
    });

    const enq1 = queue.enqueueLocalFiles({ filePaths: ['C:\\v\\fail.mp4'] });
    await new Promise((r) => setTimeout(r, 20));
    const failedJobId = enq1.enqueued[0]?.id ?? '';
    expect(queue.listJobs()[0]?.status).toBe('failed');

    expect(queue.retryJob(failedJobId)?.status).toBe('running');
    await new Promise((r) => setTimeout(r, 20));
    expect(queue.listJobs()).toEqual([]);

    const enq2 = queue.enqueueLocalFiles({ filePaths: ['C:\\v\\cancel.mp4'] });
    const cancelId = enq2.enqueued[0]?.id ?? '';
    expect(queue.cancelJob(cancelId)).toBe(true);
    expect(aborted).toBe(true);
    expect(queue.dismissJob('missing')).toBe(false);
  });

  it('dispatches and deduplicates video URLs and embedded backfill jobs', async () => {
    const clipVideoUrl = vi
      .fn()
      .mockImplementation((input: { taskId: string; url: string }) =>
        Promise.resolve(ok(makeDoc(input.taskId, `url:${input.url}`))),
      );
    const backfillEmbeddedVideo = vi
      .fn()
      .mockImplementation((input: { taskId: string; docId: string; mediaId: string }) =>
        Promise.resolve(ok(makeDoc(input.taskId, `emb:${input.docId}:${input.mediaId}`))),
      );
    const regenerateVideoNote = vi
      .fn()
      .mockImplementation((input: { taskId: string; docId: string }) =>
        Promise.resolve(ok(makeDoc(input.taskId, `regen:${input.docId}`))),
      );

    const queue = new VideoJobQueue({
      localImporter: { importLocalFile: vi.fn() },
      remoteRunner: { clipVideoUrl, backfillEmbeddedVideo, regenerateVideoNote },
      logger: createNoopLogger(),
    });

    const urlRes = queue.enqueueVideoUrls({
      urls: [
        'https://www.bilibili.com/video/BV1xx411c7mD',
        'https://www.bilibili.com/video/BV1xx411c7mD',
      ],
    });
    expect(urlRes.enqueued).toHaveLength(1);
    expect(urlRes.skippedDuplicates).toBe(1);

    const emb1 = queue.enqueueEmbeddedBackfill({
      docId: 'd1',
      mediaId: 'm1',
      displayTitle: 'Post',
    });
    const embDup = queue.enqueueEmbeddedBackfill({ docId: 'd1', mediaId: 'm1' });
    expect(emb1).not.toBeNull();
    expect(embDup).toBeNull();

    const reg1 = queue.enqueueRegenerateNote({ docId: 'd1' });
    const regDup = queue.enqueueRegenerateNote({ docId: 'd1' });
    expect(reg1).not.toBeNull();
    expect(regDup).toBeNull();

    await new Promise((r) => setTimeout(r, 40));
    expect(clipVideoUrl).toHaveBeenCalledTimes(1);
    expect(backfillEmbeddedVideo).toHaveBeenCalledTimes(1);
    expect(regenerateVideoNote).toHaveBeenCalledTimes(1);
    expect(queue.listJobs()).toEqual([]);
  });

  it('catches unexpected runJob throws, marks job failed, and continues pumping subsequent jobs', async () => {
    const order: string[] = [];
    const importLocalFile = vi.fn<LocalVideoImporter['importLocalFile']>((input) => {
      order.push(input.filePath);
      if (input.filePath.includes('throw')) {
        return Promise.reject(new Error('unexpected crash'));
      }
      return Promise.resolve(ok(makeDoc(input.taskId, 'after-throw')));
    });

    const events: VideoQueueUpdateEvent[] = [];
    const queue = new VideoJobQueue({
      localImporter: { importLocalFile },
      logger: createNoopLogger(),
      onUpdate: (ev) => events.push(ev),
    });

    queue.enqueueLocalFiles({
      filePaths: ['C:\\v\\throw.mp4', 'C:\\v\\next.mp4'],
    });
    await new Promise((r) => setTimeout(r, 40));

    expect(order).toEqual(['C:\\v\\throw.mp4', 'C:\\v\\next.mp4']);
    expect(events.some((e) => e.failed?.error === 'unexpected crash')).toBe(true);
    expect(events.some((e) => e.completed?.title === 'after-throw')).toBe(true);
    const remaining = queue.listJobs();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.status).toBe('failed');
    expect(remaining[0]?.error).toBe('unexpected crash');

    // Re-enqueuing the same path is allowed after failure (not locked as running)
    const reEnq = queue.enqueueLocalFiles({ filePaths: ['C:\\v\\throw.mp4'] });
    expect(reEnq.enqueued).toHaveLength(1);
    expect(reEnq.skippedDuplicates).toBe(0);
  });

  it('persists queued/running jobs across restart, downgrades interrupted running to failed, and normalizes URL dedupe keys', async () => {
    const store = new LocalStore(':memory:');
    try {
      store.setAuthSession(user('alice'));
      const persistence = createKvVideoJobStore(store);
      store.setKv(
        workspaceKey(VIDEO_JOB_QUEUE_KV_KEY, user('alice')),
        JSON.stringify([
          {
            id: 'int-1',
            sourceKind: 'local_file',
            dedupeKey: 'file:c:\\v\\crash.mp4',
            filePath: 'C:\\v\\crash.mp4',
            sourceLabel: 'crash.mp4',
            displayTitle: 'crash.mp4',
            status: 'running',
            stage: 'downloading',
            message: 'downloading...',
            error: null,
            createdAt: '2026-12-23T00:00:00.000Z',
            updatedAt: '2026-12-23T00:00:00.000Z',
          },
          {
            id: 'q-1',
            sourceKind: 'local_file',
            dedupeKey: 'file:c:\\v\\resume.mp4',
            filePath: 'C:\\v\\resume.mp4',
            sourceLabel: 'resume.mp4',
            displayTitle: 'resume.mp4',
            status: 'queued',
            stage: 'queued',
            message: 'queued',
            error: null,
            createdAt: '2026-12-23T00:00:01.000Z',
            updatedAt: '2026-12-23T00:00:01.000Z',
          },
        ]),
      );

      const resumed: string[] = [];
      const queue = new VideoJobQueue({
        localImporter: {
          importLocalFile: (input) => {
            resumed.push(input.filePath);
            return Promise.resolve(ok(makeDoc(input.taskId, 'resumed')));
          },
        },
        persistence,
        logger: createNoopLogger(),
      });
      await new Promise((r) => setTimeout(r, 30));

      expect(resumed).toEqual(['C:\\v\\resume.mp4']);
      const jobs = queue.listJobs();
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.id).toBe('int-1');
      expect(jobs[0]?.status).toBe('failed');
      expect(jobs[0]?.error).toBe(INTERRUPTED_JOB_ERROR);

      // dispose() must preserve persisted jobs instead of wiping them
      queue.dispose();
      expect(persistence.load()).toHaveLength(1);

      expect(
        normalizeVideoUrlForKey(
          'https://www.bilibili.com/video/BV1xx411c7mD?spm_id_from=333.1007&vd_source=abc',
        ),
      ).toBe(normalizeVideoUrlForKey('https://www.bilibili.com/video/BV1xx411c7mD'));
      expect(
        buildCanonicalVideoSourceKey(
          'https://www.bilibili.com/video/BV1xx411c7mD?p=1',
          'bilibili',
          'BV1xx411c7mD',
        ),
      ).toBe('bili:BV1xx411c7mD');
      expect(
        buildCanonicalVideoSourceKey(
          'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
          'bilibili',
          'BV1xx411c7mD',
        ),
      ).toBe('bili:BV1xx411c7mD:p2');
      expect(
        buildCanonicalVideoSourceKey(
          'https://www.youtube.com/watch?v=abc&si=track',
          'youtube',
          'abc',
        ),
      ).toBe('youtube:abc');
    } finally {
      store.close();
    }
  });
});
