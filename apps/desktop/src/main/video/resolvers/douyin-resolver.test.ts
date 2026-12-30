import { testDocumentWriter } from '../../test-document-writer.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { ok } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestLocalStore } from '../../db/test-local-store.js';
import { CasBlobStore } from '../../storage/cas-blob-store.js';
import { attachLocalMediaToDocument } from '../video-attach-local.js';
import { douyinResolver } from './douyin-resolver.js';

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

describe('douyinResolver & lean L4 attachLocalMediaToDocument', () => {
  let rootDir = '';

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-wave3b-'));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('extracts Douyin URL from share text and resolves L2 captured stream or L4 metadata fallback', async () => {
    const captureHit = vi.fn().mockResolvedValueOnce(
      ok({
        finalUrl: 'https://www.douyin.com/video/7400000000000000001',
        title: 'Douyin Demo',
        thumbnailUrl: 'https://img.example.com/p.jpg',
        directVideoUrl: 'https://v26-web.douyinvod.com/clip.mp4',
        directVideoConfirmedMuxed: true,
        directAudioUrl: 'https://v26-web.douyinvod.com/audio.m4a',
        fallbackVideoUrls: ['https://v26-web.douyinvod.com/clip-alt.mp4'],
        dashPair: {
          videoUrl: 'https://v26-web.douyinvod.com/dash-v.mp4',
          audioUrl: 'https://v26-web.douyinvod.com/audio.m4a',
        },
        headers: { Referer: 'https://www.douyin.com/' },
      }),
    );
    const res = await douyinResolver.resolveMetadata({
      url: '快看 https://v.douyin.com/iAbCdEf/ 复制此链接',
      route: { kind: 'video', platform: 'douyin' },
      ytDlp: { dumpMetadata: vi.fn() },
      ytDlpOpts: {},
      getCookieHeader: () => Promise.resolve(''),
      captureViaBrowser: captureHit,
      logger: createNoopLogger(),
    });
    expect(captureHit).toHaveBeenCalledWith('https://v.douyin.com/iAbCdEf/');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.videoId).toBe('7400000000000000001');
    expect(res.value.directVideoUrl).toBe('https://v26-web.douyinvod.com/clip.mp4');
    expect(res.value.directVideoConfirmedMuxed).toBe(true);
    expect(res.value.directAudioUrl).toBe('https://v26-web.douyinvod.com/audio.m4a');
    expect(res.value.fallbackVideoUrls).toEqual(['https://v26-web.douyinvod.com/clip-alt.mp4']);
    expect(res.value.dashPair).toEqual({
      videoUrl: 'https://v26-web.douyinvod.com/dash-v.mp4',
      audioUrl: 'https://v26-web.douyinvod.com/audio.m4a',
    });
    expect(res.value.isMetadataFallbackOnly).toBeUndefined();

    const captureMiss = vi.fn().mockResolvedValueOnce(
      ok({
        finalUrl: 'https://www.douyin.com/video/7400000000000000002',
        title: 'Protected Video',
        headers: {},
      }),
    );
    const fallbackRes = await douyinResolver.resolveMetadata({
      url: 'https://www.douyin.com/video/7400000000000000002',
      route: { kind: 'video', platform: 'douyin', videoId: '7400000000000000002' },
      ytDlp: { dumpMetadata: vi.fn() },
      ytDlpOpts: {},
      getCookieHeader: () => Promise.resolve(''),
      captureViaBrowser: captureMiss,
      logger: createNoopLogger(),
    });
    expect(fallbackRes.ok).toBe(true);
    if (!fallbackRes.ok) return;
    expect(fallbackRes.value.isMetadataFallbackOnly).toBe(true);
  });

  it('attaches a local mp4 directly into CAS and updates mediaManifest without running AI', async () => {
    const store = new TestLocalStore(join(rootDir, 'clipopo.db'));
    const cas = new CasBlobStore(join(rootDir, 'blobs'), store);
    const mp4Path = join(rootDir, 'manual.mp4');
    await writeFile(mp4Path, Buffer.from('fake-mp4-video-bytes'));
    const documents = testDocumentWriter(store);
    const update = vi.spyOn(documents, 'update');

    try {
      const doc = store.createDocument({
        kind: 'video_note',
        title: 'DRM Card',
        contentMd: '![DRM Card](media://v1)',
        mediaManifest: [
          {
            id: 'v1',
            kind: 'embed',
            sourceUrl: 'https://example.com/drm',
            role: 'content',
            archiveState: 'metadata_only',
            status: 'remote_only',
          },
        ],
      });

      const res = await attachLocalMediaToDocument(
        {
          localStore: store,
          casStore: cas,
          documents,
          ffmpegService: {
            probeMedia: () =>
              Promise.resolve(
                ok({ durationSec: 42, width: 1280, height: 720, hasVideo: true, hasAudio: true }),
              ),
            extractCoverFrame: () => Promise.resolve(ok(join(rootDir, 'none.jpg'))),
          },
          logger: createNoopLogger(),
          tempDir: rootDir,
        },
        { docId: doc.id, mediaId: 'v1', filePath: mp4Path },
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const updatedAsset = res.value.mediaManifest[0];
      expect(updatedAsset?.status).toBe('local');
      expect(updatedAsset?.archiveState).toBe('archived');
      expect(updatedAsset?.kind).toBe('video');
      expect(updatedAsset?.durationSec).toBe(42);
      expect(updatedAsset?.blobHash).toBeTruthy();
      expect(res.value.contentMd).toBe('![DRM Card](media://v1)');
      expect(update).toHaveBeenCalledTimes(1);
    } finally {
      store.close();
    }
  });
});
