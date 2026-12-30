import { testDocumentWriter } from '../test-document-writer.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestLocalStore } from '../db/test-local-store.js';
import { createClipTraceRecorder } from '../diagnostics/trace-recorder.js';
import { CasBlobStore } from '../storage/cas-blob-store.js';
import type { ImageFetcher } from './electron-capturer.js';
import { runArticleMediaRepair } from './article-media-repair.js';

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
  const localStore = new TestLocalStore(join(dir, 'clipopo.db'));
  const casStore = new CasBlobStore(join(dir, 'blobs'), localStore);
  const traceRecorder = createClipTraceRecorder({ rootDir: join(dir, 'traces'), logger });
  const imageFetcher = {
    fetchImage: vi.fn(() =>
      Promise.resolve({
        data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        mimeType: 'image/png',
      }),
    ),
  };

  const service = {
    localStore,
    casStore,
    documents: testDocumentWriter(localStore),
    imageFetcher,
    traceRecorder,
  };

  return { localStore, casStore, service, imageFetcher, traceRecorder };
}

describe('Article media repair', () => {
  it('rejects a still returned for a motion clip, then repairs only the media when a video is available', async () => {
    const { localStore, service, traceRecorder } = setupHarness();
    try {
      const doc = localStore.createDocument({
        kind: 'article_clip',
        title: '实况图',
        contentMd: '用户批注\n\n![实况图](media://m1)',
        tags: [],
        mediaManifest: [
          {
            id: 'm1',
            kind: 'live_photo',
            sourceUrl: 'https://cdn.example.com/still.png',
            motionUrl: 'https://cdn.example.com/video.mp4',
            status: 'local',
            blobHash: 'a'.repeat(64),
            archiveState: 'failed',
          },
        ],
      });
      const fetchMedia = vi
        .fn<NonNullable<ImageFetcher['fetchMedia']>>()
        .mockResolvedValueOnce({ data: new Uint8Array([1]), mimeType: 'image/png' })
        .mockResolvedValueOnce({ data: new Uint8Array([2]), mimeType: 'video/mp4' });
      const deps = { ...service, imageFetcher: { ...service.imageFetcher, fetchMedia } };
      const update = vi.spyOn(service.documents, 'update');
      const repair = () => runArticleMediaRepair(deps, { doc, signal: localStore.workspaceSignal });
      expect((await repair()).ok).toBe(false);
      expect(update).not.toHaveBeenCalled();
      const failed = await traceRecorder.findTrace({ documentId: doc.id });
      expect(failed?.record.mediaFailures[0]?.reason).toBe('invalid_mime');
      const result = await repair();
      expect(result.ok && result.value.contentMd).toBe(doc.contentMd);
      expect(result.ok && result.value.mediaManifest[0]?.motionBlobHash).toMatch(/^[a-f0-9]{64}$/);
      const changes = update.mock.calls[0]?.[1](doc);
      expect(changes).not.toHaveProperty('contentMd');
      expect(changes?.mediaManifest).toMatchObject([
        {
          archiveState: 'archived',
          motionBlobHash: result.ok && result.value.mediaManifest[0]?.motionBlobHash,
          blobHash: 'a'.repeat(64),
        },
      ]);
      const newer = { ...doc.mediaManifest[0]!, blobHash: 'c'.repeat(64), title: '新标题' };
      const merge = update.mock.calls[0]![1];
      expect(merge({ ...doc, mediaManifest: [newer] })?.mediaManifest).toMatchObject([
        { ...newer, archiveState: 'archived' },
      ]);
      const replaced = { ...newer, motionUrl: 'https://cdn.example.com/new.mp4' };
      expect(merge({ ...doc, mediaManifest: [replaced] })?.mediaManifest).toEqual([replaced]);
    } finally {
      localStore.close();
    }
  });

  it('reports a partial repair when a still was recovered but the page had no motion URL', async () => {
    const { localStore, service, traceRecorder } = setupHarness();
    try {
      const doc = localStore.createDocument({
        kind: 'article_clip',
        title: '缺少动态地址',
        contentMd: '![实况图](media://m1)',
        tags: [],
        mediaManifest: [
          {
            id: 'm1',
            kind: 'live_photo',
            sourceUrl: 'https://cdn.example.com/still.png',
            status: 'failed',
          },
        ],
      });
      const result = await runArticleMediaRepair(service, {
        doc,
        signal: localStore.workspaceSignal,
      });
      expect(result.ok && result.value.mediaManifest).toMatchObject([
        { status: 'local', archiveState: 'failed', motionBlobHash: null },
      ]);
      const trace = await traceRecorder.findTrace({ documentId: doc.id });
      expect(trace?.record).toMatchObject({
        outcome: 'degraded',
        mediaSummary: { failed: 1, local: 0 },
        steps: [{ status: 'warn' }],
      });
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
      });

      imageFetcher.fetchImage.mockResolvedValueOnce(null as unknown as never);
      const allFailed = await runArticleMediaRepair(service, {
        doc,
        signal: localStore.workspaceSignal,
      });
      expect(allFailed.ok).toBe(false);
      if (!allFailed.ok) {
        expect(allFailed.error.retryable).toBe(true);
      }

      const repaired = await runArticleMediaRepair(service, {
        doc,
        signal: localStore.workspaceSignal,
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
});
