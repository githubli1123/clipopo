import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { createAppError, err, ok } from '@clipopo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import { createClipTraceRecorder } from '../diagnostics/trace-recorder.js';
import { MdMirrorService } from '../mirror/md-mirror.js';
import { CasBlobStore } from '../storage/cas-blob-store.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
import { ClipQueueService } from './clip-queue-service.js';
import { ClipService } from './clip-service.js';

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

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function setupHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-article-reparse-'));
  tempDirs.push(dir);
  const logger = createNoopLogger();
  const localStore = new LocalStore(join(dir, 'clipopo.db'));
  const casStore = new CasBlobStore(join(dir, 'blobs'), localStore);
  const mdMirror = new MdMirrorService(localStore, casStore, logger);
  const traceRecorder = createClipTraceRecorder({ rootDir: join(dir, 'traces'), logger });
  const cloudClient = { clean: vi.fn() } as unknown as CloudApiClient;

  const capturer = {
    capture: vi.fn((url: string) =>
      Promise.resolve({
        finalUrl: url,
        html: `<html><head><title>Refreshed Full Article</title><meta name="author" content="Alice" /></head><body><article><h1>Refreshed Full Article</h1><p>This is the complete article content fetched after logging in with rich details and multiple paragraphs.</p><img src="https://img.example.com/fresh.png" /></article></body></html>`,
      }),
    ),
  };

  const imageFetcher = {
    fetchImage: vi.fn(() =>
      Promise.resolve({
        data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        mimeType: 'image/png',
      }),
    ),
  };

  const service = new ClipService({
    localStore,
    casStore,
    mdMirror,
    cloudClient,
    capturer,
    imageFetcher,
    logger,
    traceRecorder,
  });

  return { localStore, casStore, service, capturer, imageFetcher, traceRecorder };
}

describe('Article re-parse & media repair', () => {
  it('overwrites existing article_clip in place while preserving id, createdAt, and tags', async () => {
    const { localStore, service, traceRecorder } = setupHarness();
    try {
      const original = localStore.createDocument({
        kind: 'article_clip',
        title: 'Truncated Preview',
        contentMd: 'Please sign in to read more.',
        tags: ['深度阅读', '待整理'],
        sourceUrl: 'https://example.com/articles/42',
        syncPolicy: 'local_only',
      });

      const res = await service.reparseDocument({
        docId: original.id,
        mode: 'full',
        targetMode: 'overwrite',
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.id).toBe(original.id);
      expect(res.value.createdAt).toBe(original.createdAt);
      expect(res.value.tags).toEqual(['深度阅读', '待整理']);
      expect(res.value.title).toBe('Refreshed Full Article');
      expect(res.value.contentMd).toContain('complete article content');
      expect(res.value.contentMd).toContain('blob://');
      expect(res.value.localRev).toBe(2);
      expect(localStore.listDocuments()).toHaveLength(1);

      const latestTrace = await traceRecorder.findTrace({ documentId: original.id });
      expect(latestTrace?.record.outcome).toBe('ok');
    } finally {
      localStore.close();
    }
  });

  it('aborts overwrite with CONFLICT when user edits contentMd concurrently, and supports saving a copy', async () => {
    const { localStore, service, capturer } = setupHarness();
    try {
      const original = localStore.createDocument({
        kind: 'article_clip',
        title: 'Original Post',
        contentMd: 'Initial captured text',
        tags: ['技术'],
        sourceUrl: 'https://example.com/articles/99',
        syncPolicy: 'local_only',
      });

      capturer.capture.mockImplementationOnce(async (url: string) => {
        await Promise.resolve();
        localStore.updateDocument(original.id, { contentMd: 'User hand-edited paragraph' });
        return {
          finalUrl: url,
          html: '<html><head><title>New</title></head><body><article><p>Remote refreshed body content with plenty of text.</p></article></body></html>',
        };
      });

      const conflictRes = await service.reparseDocument({
        docId: original.id,
        mode: 'full',
        targetMode: 'overwrite',
      });
      expect(conflictRes.ok).toBe(false);
      if (!conflictRes.ok) {
        expect(conflictRes.error.code).toBe('CONFLICT');
      }
      expect(localStore.getDocument(original.id)?.contentMd).toBe('User hand-edited paragraph');

      const copyRes = await service.reparseDocument({
        docId: original.id,
        mode: 'full',
        targetMode: 'copy',
      });
      expect(copyRes.ok).toBe(true);
      if (!copyRes.ok) return;
      expect(copyRes.value.id).not.toBe(original.id);
      expect(copyRes.value.title).toContain('（重新解析）');
      expect(copyRes.value.tags).toEqual(['技术']);
      expect(localStore.listDocuments()).toHaveLength(2);
    } finally {
      localStore.close();
    }
  });

  it('repairs failed images in place without overwriting user text edits, and reports retryable error when all fail', async () => {
    const { localStore, service, imageFetcher, traceRecorder } = setupHarness();
    try {
      const doc = localStore.createDocument({
        kind: 'article_clip',
        title: 'Post with missing image',
        contentMd: '我的手写批注段落。\n\n![配图](https://cdn.example.com/missing.png)',
        tags: ['设计'],
        sourceUrl: 'https://example.com/design/1',
        mediaManifest: [
          {
            id: 'img-1',
            kind: 'image',
            sourceUrl: 'https://cdn.example.com/missing.png',
            blobHash: null,
            status: 'failed',
          },
        ],
        syncPolicy: 'local_only',
      });

      imageFetcher.fetchImage.mockResolvedValueOnce(null as unknown as never);
      const allFailed = await service.reparseDocument({
        docId: doc.id,
        mode: 'repair_media',
        targetMode: 'overwrite',
      });
      expect(allFailed.ok).toBe(false);
      if (!allFailed.ok) {
        expect(allFailed.error.retryable).toBe(true);
      }

      const repaired = await service.reparseDocument({
        docId: doc.id,
        mode: 'repair_media',
        targetMode: 'overwrite',
      });
      expect(repaired.ok).toBe(true);
      if (!repaired.ok) return;
      expect(repaired.value.contentMd).toContain('我的手写批注段落。');
      expect(repaired.value.contentMd).toContain('![配图](blob://');
      expect(repaired.value.mediaManifest[0]?.status).toBe('local');
      expect(repaired.value.mediaManifest[0]?.blobHash).toBeTruthy();

      const latestTrace = await traceRecorder.findTrace({ documentId: doc.id });
      expect(latestTrace?.record.outcome).toBe('ok');
    } finally {
      localStore.close();
    }
  });

  it('deduplicates active re-parse tasks per docId in ClipQueueService and supports retry after failure', async () => {
    let calls = 0;
    const reparseDocument = vi.fn(async () => {
      calls += 1;
      await Promise.resolve();
      if (calls === 1) {
        return err(createAppError('INTERNAL_ERROR', 'temporary failure', { retryable: true }));
      }
      return ok({
        id: 'doc-q1',
        ownerUserId: null,
        kind: 'article_clip' as const,
        title: 'Reparsed Title',
        contentMd: 'ok',
        folderPath: null,
        tags: [],
        sourceUrl: 'https://example.com/q1',
        author: null,
        publishedAt: null,
        clipRule: 'generic',
        wordCount: 2,
        assetHashes: [],
        mediaManifest: [],
        syncPolicy: 'local_only' as const,
        syncStatus: 'local' as const,
        baseVersion: 0,
        localRev: 2,
        conflictOf: null,
        createdAt: '2026-12-28T00:00:00.000Z',
        updatedAt: '2026-12-28T00:01:00.000Z',
        deletedAt: null,
      });
    });

    const queue = new ClipQueueService({
      clipService: {
        clipUrl: vi.fn(),
        cancelActiveClip: vi.fn(() => false),
        reparseDocument,
      },
      logger: createNoopLogger(),
    });

    const t1 = queue.enqueueReparse({
      docId: 'doc-q1',
      url: 'https://example.com/q1',
      title: 'Doc Q1',
      syncPolicy: 'local_only',
      mode: 'full',
      targetMode: 'overwrite',
    });
    const dup = queue.enqueueReparse({
      docId: 'doc-q1',
      url: 'https://example.com/q1',
      title: 'Doc Q1',
      syncPolicy: 'local_only',
      mode: 'full',
      targetMode: 'overwrite',
    });
    expect(t1?.docId).toBe('doc-q1');
    expect(t1?.displayTitle).toBe('重新采集：Doc Q1');
    expect(dup).toBeNull();

    await vi.waitFor(() => expect(queue.listTasks()[0]?.status).toBe('failed'));
    const retried = queue.retryTask(t1!.id);
    expect(retried).not.toBeNull();
    await vi.waitFor(() => expect(queue.listTasks()).toEqual([]));
    expect(reparseDocument).toHaveBeenCalledTimes(2);
  });
});
