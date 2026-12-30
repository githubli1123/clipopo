import { testDocumentWriter } from '../test-document-writer.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestLocalStore } from '../db/test-local-store.js';
import { createClipTraceRecorder } from '../diagnostics/trace-recorder.js';
import { CasBlobStore } from '../storage/cas-blob-store.js';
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
