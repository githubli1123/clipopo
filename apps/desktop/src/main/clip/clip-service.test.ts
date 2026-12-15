import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { createAppError, err, ok } from '@clipopo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import { MdMirrorService } from '../mirror/md-mirror.js';
import { CasBlobStore } from '../storage/cas-blob-store.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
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
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function setupHarness(cloudClient: CloudApiClient) {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-clipsvc-'));
  tempDirs.push(dir);
  const logger = createNoopLogger();
  const localStore = new LocalStore(join(dir, 'clipopo.db'));
  const casStore = new CasBlobStore(join(dir, 'blobs'), localStore);
  const mdMirror = new MdMirrorService(localStore, casStore, logger);
  const onDocumentChanged = vi.fn();

  const capturer = {
    capture: vi.fn((url: string) =>
      Promise.resolve({
        finalUrl: url,
        html: `<html><head><title>Test Post</title></head><body><div id="js_content"><p>Clean body content</p><img data-src="https://img.example.com/pic.png" /></div></body></html>`,
      }),
    ),
  };

  const imageFetcher = {
    fetchImage: vi.fn(() =>
      Promise.resolve({
        data: new Uint8Array([137, 80, 78, 71]),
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
    onDocumentChanged,
  });

  return { localStore, casStore, service, capturer, imageFetcher, onDocumentChanged };
}

describe('ClipService', () => {
  it('uses cloud cleaning for cloud_sync when authenticated and archives used images in CAS', async () => {
    const cloudClean = vi.fn(() =>
      Promise.resolve(
        ok({
          status: 'ok' as const,
          markdown: 'Cloud cleaned ![pic](https://img.example.com/pic.png)',
          doc: { title: 'Cloud Title', author: 'Alice' },
          usedImages: [{ url: 'https://img.example.com/pic.png' }],
          rule: 'weixin',
          wordCount: 15,
        }),
      ),
    );

    const { localStore, service, imageFetcher, onDocumentChanged } = setupHarness({
      clean: cloudClean,
    } as unknown as CloudApiClient);

    try {
      localStore.setAuthSession({
        serverUrl: 'http://127.0.0.1:8787',
        accessToken: 'tok',
        user: { id: 'u1', email: 'a@b.com', createdAt: '2026-12-09T00:00:00.000Z' },
        device: {
          id: 'd1',
          userId: 'u1',
          name: 'PC',
          platform: 'desktop_win',
          lastSeenAt: '2026-12-09T00:00:00.000Z',
          createdAt: '2026-12-09T00:00:00.000Z',
        },
      });

      const res = await service.clipUrl({
        url: 'https://mp.weixin.qq.com/s/test',
        syncPolicy: 'cloud_sync',
      });
      expect(res.ok).toBe(true);
      if (!res.ok) {
        return;
      }

      expect(cloudClean).toHaveBeenCalledTimes(1);
      expect(imageFetcher.fetchImage).toHaveBeenCalledWith(
        'https://img.example.com/pic.png',
        'https://mp.weixin.qq.com/s/test',
      );
      expect(onDocumentChanged).toHaveBeenCalledTimes(1);
      expect(res.value.title).toBe('Cloud Title');
      expect(res.value.assetHashes).toHaveLength(1);
      expect(res.value.contentMd).toContain(`blob://${res.value.assetHashes[0]}`);
    } finally {
      localStore.close();
    }
  });

  it('never calls cloud clean for local_only items and falls back locally when cloud is offline', async () => {
    const cloudClean = vi.fn(() =>
      Promise.resolve(
        err(createAppError('INTERNAL_ERROR', 'Network unreachable', { retryable: true })),
      ),
    );

    const { localStore, service, onDocumentChanged } = setupHarness({
      clean: cloudClean,
    } as unknown as CloudApiClient);

    try {
      localStore.setAuthSession({
        serverUrl: 'http://127.0.0.1:8787',
        accessToken: 'tok',
        user: { id: 'u1', email: 'a@b.com', createdAt: '2026-12-09T00:00:00.000Z' },
        device: {
          id: 'd1',
          userId: 'u1',
          name: 'PC',
          platform: 'desktop_win',
          lastSeenAt: '2026-12-09T00:00:00.000Z',
          createdAt: '2026-12-09T00:00:00.000Z',
        },
      });

      const localOnlyRes = await service.clipUrl({
        url: 'https://mp.weixin.qq.com/s/private',
        syncPolicy: 'local_only',
      });
      expect(localOnlyRes.ok).toBe(true);
      expect(cloudClean).not.toHaveBeenCalled();
      expect(onDocumentChanged).not.toHaveBeenCalled();

      const fallbackRes = await service.clipUrl({
        url: 'https://mp.weixin.qq.com/s/offline',
        syncPolicy: 'cloud_sync',
      });
      expect(fallbackRes.ok).toBe(true);
      expect(cloudClean).toHaveBeenCalledTimes(1);
      if (fallbackRes.ok) {
        expect(fallbackRes.value.clipRule).toBe('weixin');
      }
    } finally {
      localStore.close();
    }
  });

  it('archives image and video poster into CAS and persists mediaManifest with media:// refs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-clipmedia-'));
    tempDirs.push(dir);
    const logger = createNoopLogger();
    const localStore = new LocalStore(join(dir, 'clipopo.db'));
    const casStore = new CasBlobStore(join(dir, 'blobs'), localStore);
    const mdMirror = new MdMirrorService(localStore, casStore, logger);
    const onDocumentChanged = vi.fn();

    const capturer = {
      capture: vi.fn((url: string) =>
        Promise.resolve({
          finalUrl: url,
          captureProfile: 'desktop' as const,
          html: `<!doctype html><html><head><title>Rich Blog</title></head><body><article>
            <h1>Rich Blog</h1>
            <p>${'Rich technical article body with video and embed support. '.repeat(3)}</p>
            <img src="https://cdn.example.com/diagram.png" alt="Diagram" />
            <video poster="https://cdn.example.com/poster.jpg" title="Demo Video">
              <source src="https://cdn.example.com/demo.mp4" type="video/mp4" />
            </video>
            <iframe src="https://player.bilibili.com/player.html?bvid=BV1xx" title="B站视频"></iframe>
          </article></body></html>`,
        }),
      ),
    };

    const imageFetcher = {
      fetchImage: vi.fn((url: string) =>
        Promise.resolve({
          data: new Uint8Array(url.includes('poster') ? [255, 216, 255] : [137, 80, 78, 71]),
          mimeType: url.includes('poster') ? 'image/jpeg' : 'image/png',
        }),
      ),
    };

    const service = new ClipService({
      localStore,
      casStore,
      mdMirror,
      cloudClient: {} as CloudApiClient,
      capturer,
      imageFetcher,
      logger,
      onDocumentChanged,
    });

    try {
      const res = await service.clipUrl({
        url: 'https://blog.example.com/posts/rich',
        syncPolicy: 'local_only',
      });
      expect(res.ok).toBe(true);
      if (!res.ok) {
        return;
      }

      expect(res.value.mediaManifest).toHaveLength(3);
      expect(res.value.assetHashes).toHaveLength(2);
      const imgAsset = res.value.mediaManifest.find((m) => m.kind === 'image');
      const videoAsset = res.value.mediaManifest.find((m) => m.kind === 'video');
      const embedAsset = res.value.mediaManifest.find((m) => m.kind === 'embed');

      expect(imgAsset?.status).toBe('local');
      expect(imgAsset?.blobHash).toBeTruthy();
      expect(videoAsset?.status).toBe('remote_only');
      expect(videoAsset?.posterBlobHash).toBeTruthy();
      expect(videoAsset?.blobHash).toBeNull();
      expect(embedAsset?.provider).toBe('bilibili');

      expect(res.value.contentMd).toContain(`blob://${imgAsset?.blobHash}`);
      expect(res.value.contentMd).toContain(`media://${videoAsset?.id}`);
      expect(res.value.contentMd).toContain(`media://${embedAsset?.id}`);
    } finally {
      localStore.close();
    }
  });
});
