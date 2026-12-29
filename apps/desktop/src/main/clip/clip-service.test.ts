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
import type { ClipDebugDumpPayload } from './clip-debug-dumper.js';
import { ClipService } from './clip-service.js';
import type { PageCapturer } from './electron-capturer.js';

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

  return { localStore, casStore, service, capturer, imageFetcher, onDocumentChanged, mdMirror };
}

describe('ClipService', () => {
  it('does not commit a document after logout during cloud cleaning or asset archival', async () => {
    const clean = vi.fn();
    const { service, localStore, imageFetcher, onDocumentChanged } = setupHarness({
      clean,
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

      const session = localStore.getAuthSession();
      const result = ok({
        status: 'ok',
        markdown: '![pic](https://img.example.com/pic.png)',
        doc: { title: 'private' },
        media: [
          {
            id: 'm1',
            kind: 'image',
            sourceUrl: 'https://img.example.com/pic.png',
            status: 'pending',
          },
        ],
        rule: 'weixin',
        wordCount: 1,
      });
      clean.mockImplementationOnce(() => {
        localStore.setAuthSession(null);
        return Promise.resolve(result);
      });
      const input = { url: 'https://mp.weixin.qq.com/s/test' };
      expect((await service.clipUrl(input)).ok).toBe(false);
      expect(localStore.listDocuments()).toHaveLength(0);
      localStore.setAuthSession(session);
      clean.mockResolvedValue(result);
      imageFetcher.fetchImage.mockImplementationOnce(async () => {
        await Promise.resolve();
        localStore.setAuthSession(null);
        return { data: new Uint8Array([1, 2, 3]), mimeType: 'image/png' };
      });
      expect((await service.clipUrl(input)).ok).toBe(false);
      expect(imageFetcher.fetchImage).toHaveBeenCalledOnce();
      expect(localStore.listDocuments()).toHaveLength(0);
      expect(onDocumentChanged).not.toHaveBeenCalled();
    } finally {
      localStore.close();
    }
  });

  it('schedules sync once even if exporting the committed article fails', async () => {
    const { localStore, service, mdMirror, onDocumentChanged } = setupHarness({} as CloudApiClient);
    try {
      vi.spyOn(mdMirror, 'syncDocument').mockRejectedValue(new Error('read-only vault'));
      const saved = await service.clipUrl({ url: 'https://mp.weixin.qq.com/s/export' });
      expect(saved.ok).toBe(true);
      expect(localStore.listDocuments()).toHaveLength(1);
      expect(onDocumentChanged).toHaveBeenCalledOnce();
    } finally {
      localStore.close();
    }
  });

  it('uses cloud cleaning for cloud_sync when authenticated and archives used images in CAS', async () => {
    const cloudClean = vi.fn(() =>
      Promise.resolve(
        ok({
          status: 'ok' as const,
          markdown: 'Cloud cleaned ![pic](https://img.example.com/pic.png)',
          doc: { title: 'Cloud Title', author: 'Alice' },
          media: [
            {
              id: 'm1',
              kind: 'image' as const,
              sourceUrl: 'https://img.example.com/pic.png',
              status: 'pending' as const,
            },
          ],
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

  it('extracts share-text URLs, forwards progress events, and archives live_photo image + motion mp4 into CAS', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-xhs-live-'));
    tempDirs.push(dir);
    const logger = createNoopLogger();
    const localStore = new LocalStore(join(dir, 'clipopo.db'));
    const casStore = new CasBlobStore(join(dir, 'blobs'), localStore);
    const mdMirror = new MdMirrorService(localStore, casStore, logger);
    const progressEvents: Array<{ stage: string; message: string }> = [];

    const captureMock = vi.fn<PageCapturer['capture']>((_url, opts) => {
      opts?.onProgress?.({ stage: 'loading', message: 'loading' });
      return Promise.resolve({
        finalUrl: 'https://www.xiaohongshu.com/explore/6b2008b1?xsec_token=abc',
        captureProfile: 'desktop' as const,
        html: `<!doctype html><html><head><title>实况图测试</title></head><body><div id="noteContainer"><h1 id="detail-title">实况图测试</h1><div id="detail-desc">雪夜氛围感</div></div></body></html>`,
        metaHints: {
          title: '实况图测试',
          author: '甜宝',
          published: '2026-12-15',
          description: '雪夜氛围感',
        },
        mediaHints: [
          {
            kind: 'live_photo' as const,
            url: 'https://sns-webpic-qc.xhscdn.com/photo-1.jpg',
            posterUrl: 'https://sns-webpic-qc.xhscdn.com/photo-1.jpg',
            motionUrl: 'https://sns-video-bd.xhscdn.com/motion-1.mp4',
            alt: '实况图 1',
            mimeType: 'video/mp4',
            provider: 'xiaohongshu',
          },
        ],
      });
    });
    const capturer: PageCapturer = { capture: captureMock };

    const imageFetcher = {
      fetchImage: vi.fn(() =>
        Promise.resolve({
          data: new Uint8Array([255, 216, 255, 224]),
          mimeType: 'image/jpeg',
        }),
      ),
      fetchMedia: vi.fn(() =>
        Promise.resolve({
          data: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
          mimeType: 'video/mp4',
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
      onProgress: (ev) => progressEvents.push(ev),
    });

    try {
      const res = await service.clipUrl({
        url: '73 甜宝发布了一篇小红书笔记，快来看吧！😆 https://xhslink.com/o/6q8Lri9pGMr 复制本条信息，打开【小红书】App查看！',
        syncPolicy: 'local_only',
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const [calledUrl, calledOpts] = captureMock.mock.calls[0] ?? [];
      expect(calledUrl).toBe('https://xhslink.com/o/6q8Lri9pGMr');
      expect(calledOpts?.signal).toBeInstanceOf(AbortSignal);
      expect(progressEvents.map((e) => e.stage)).toEqual(['loading', 'extracting', 'archiving']);
      expect(res.value.mediaManifest).toHaveLength(1);
      const liveAsset = res.value.mediaManifest[0];
      expect(liveAsset?.kind).toBe('live_photo');
      expect(liveAsset?.status).toBe('local');
      expect(liveAsset?.blobHash).toBeTruthy();
      expect(liveAsset?.motionBlobHash).toBeTruthy();
      expect(res.value.assetHashes).toHaveLength(2);
      expect(res.value.contentMd).toContain('media://m1');
    } finally {
      localStore.close();
    }
  });

  it('requests captureScreenshot and dumps both successful and failed clips when debugDumper is enabled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-clipsvc-dump-'));
    tempDirs.push(dir);
    const logger = createNoopLogger();
    const localStore = new LocalStore(join(dir, 'clipopo.db'));
    const casStore = new CasBlobStore(join(dir, 'blobs'), localStore);
    const mdMirror = new MdMirrorService(localStore, casStore, logger);
    const dumpCalls: ClipDebugDumpPayload[] = [];
    const dumpMock = vi.fn((payload: ClipDebugDumpPayload) => {
      dumpCalls.push(payload);
      return Promise.resolve(join(dir, 'debug-clips', 'sample'));
    });
    const screenshotPng = new Uint8Array([137, 80, 78, 71]);

    const captureMock = vi.fn((url: string) =>
      Promise.resolve({
        finalUrl: url,
        html: url.includes('empty')
          ? '<html><body></body></html>'
          : '<html><head><title>Debug Clip</title></head><body><div id="js_content"><p>Debug body text</p></div></body></html>',
        screenshotPng,
      }),
    );

    const service = new ClipService({
      localStore,
      casStore,
      mdMirror,
      cloudClient: {} as CloudApiClient,
      capturer: { capture: captureMock },
      imageFetcher: { fetchImage: vi.fn(() => Promise.resolve(null)) },
      logger,
      debugDumper: { dump: dumpMock },
    });

    try {
      const okRes = await service.clipUrl({
        url: 'https://mp.weixin.qq.com/s/debug-ok',
        syncPolicy: 'local_only',
      });
      expect(okRes.ok).toBe(true);
      expect(captureMock).toHaveBeenCalledWith(
        'https://mp.weixin.qq.com/s/debug-ok',
        expect.objectContaining({ captureScreenshot: true }),
      );
      expect(dumpCalls).toHaveLength(1);
      expect(dumpCalls[0]?.finalUrl).toBe('https://mp.weixin.qq.com/s/debug-ok');
      expect(dumpCalls[0]?.cleanSource).toBe('local');
      expect(dumpCalls[0]?.screenshotPng).toBe(screenshotPng);
      expect(dumpCalls[0]?.outputMarkdown).toContain('Debug body text');

      const failRes = await service.clipUrl({
        url: 'https://mp.weixin.qq.com/s/empty',
        syncPolicy: 'local_only',
      });
      expect(failRes.ok).toBe(false);
      expect(dumpCalls).toHaveLength(2);
      expect(dumpCalls[1]?.finalUrl).toBe('https://mp.weixin.qq.com/s/empty');
      expect(dumpCalls[1]?.cleanSource).toBe('local');
      expect(dumpCalls[1]?.error?.code).toBe('INVALID_INPUT');
      expect(dumpCalls[1]?.outputMarkdown).toBeUndefined();
    } finally {
      localStore.close();
    }
  });

  it('archives decorative looping videos inline into CAS while keeping content videos remote_only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-deco-video-'));
    tempDirs.push(dir);
    const logger = createNoopLogger();
    const localStore = new LocalStore(join(dir, 'clipopo.db'));
    const casStore = new CasBlobStore(join(dir, 'blobs'), localStore);
    const mdMirror = new MdMirrorService(localStore, casStore, logger);

    const capturer: PageCapturer = {
      capture: vi.fn((url: string) =>
        Promise.resolve({
          finalUrl: url,
          captureProfile: 'desktop' as const,
          html: `<!doctype html><html><head><title>Deco Blog</title></head><body><article>
            <h1>Deco Blog</h1>
            <p>${'Rich technical article with decorative looping animation video. '.repeat(3)}</p>
            <video autoplay muted loop data-clipopo-decorative="1" src="https://cdn.example.com/loop.mp4"></video>
            <video controls src="https://cdn.example.com/full.mp4"></video>
            <video controls src="blob:unresolved"></video>
          </article></body></html>`,
        }),
      ),
    };
    const fetchMedia = vi.fn(() =>
      Promise.resolve({
        data: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
        mimeType: 'video/mp4',
      }),
    );
    const onEmbeddedVideosDiscovered = vi.fn();
    const service = new ClipService({
      onEmbeddedVideosDiscovered,
      localStore,
      casStore,
      mdMirror,
      cloudClient: {} as CloudApiClient,
      capturer,
      imageFetcher: { fetchImage: vi.fn(() => Promise.resolve(null)), fetchMedia },
      logger,
    });

    try {
      const res = await service.clipUrl({
        url: 'https://blog.example.com/deco',
        syncPolicy: 'local_only',
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const deco = res.value.mediaManifest.find((m) => m.sourceUrl.includes('loop.mp4'));
      const full = res.value.mediaManifest.find((m) => m.sourceUrl.includes('full.mp4'));
      expect(fetchMedia).toHaveBeenCalledTimes(1);
      expect(deco?.status).toBe('local');
      expect(deco?.archiveState).toBe('archived');
      expect(deco?.blobHash).toBeTruthy();
      expect(full?.status).toBe('remote_only');
      expect(full?.blobHash).toBeNull();
      expect(onEmbeddedVideosDiscovered).toHaveBeenCalledWith(res.value, [full?.id]);
      expect(res.value.mediaManifest[2]).toMatchObject({
        sourceUrl: res.value.sourceUrl,
        archiveState: 'failed',
      });
    } finally {
      localStore.close();
    }
  });

  it('keeps progress stage in extracting during clean and only enters archiving after clean succeeds', async () => {
    const stagesOnFail: string[] = [];
    const stagesOnOk: string[] = [];
    const clean = vi
      .fn()
      .mockResolvedValueOnce(
        ok({
          status: 'no_rule' as const,
          domain: 'example.com',
          message: 'Rule defuddle produced empty content',
        }),
      )
      .mockResolvedValueOnce(
        ok({
          status: 'ok' as const,
          markdown: 'Cleaned body ![pic](https://img.example.com/pic.png)',
          doc: { title: 'Stage Test' },
          media: [
            {
              id: 'm1',
              kind: 'image' as const,
              sourceUrl: 'https://img.example.com/pic.png',
              status: 'pending' as const,
            },
          ],
          rule: 'defuddle',
          wordCount: 12,
        }),
      );

    const { localStore, service } = setupHarness({ clean } as unknown as CloudApiClient);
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

      const failed = await service.clipUrl(
        { url: 'https://example.com/empty', syncPolicy: 'cloud_sync' },
        { onProgress: (ev) => stagesOnFail.push(ev.stage) },
      );
      expect(failed.ok).toBe(false);
      expect(stagesOnFail).toContain('extracting');
      expect(stagesOnFail).not.toContain('archiving');

      const succeeded = await service.clipUrl(
        { url: 'https://example.com/ok', syncPolicy: 'cloud_sync' },
        { onProgress: (ev) => stagesOnOk.push(ev.stage) },
      );
      expect(succeeded.ok).toBe(true);
      expect(stagesOnOk.indexOf('extracting')).toBeGreaterThanOrEqual(0);
      expect(stagesOnOk.indexOf('archiving')).toBeGreaterThan(stagesOnOk.indexOf('extracting'));
    } finally {
      localStore.close();
    }
  });
});
