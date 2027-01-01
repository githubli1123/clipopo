import { readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ok, videoNoteMaterials, type ClipJobDto } from '@clipopo/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ClipJobsClient } from '../sync/clip-jobs-client.js';
import { createDevice, hash, image } from '../sync/test-device.js';
import { VideoAnalysis } from './video-analysis.js';

let device: ReturnType<typeof createDevice>;
beforeEach(() => {
  device = createDevice();
});
afterEach(async () => {
  device.store.close();
  await rm(device.root, { recursive: true, force: true });
});
const action = { docId: 'doc', mediaId: 'm1', mode: 'transcript' as const };
const item = {
  id: 'm1',
  kind: 'video' as const,
  sourceUrl: 'local://v.mp4',
  blobHash: hash,
  status: 'local' as const,
};
function fixture(durationSec = 1850, hasAudio = true) {
  const tempDir = join(device.root, 'analysis');
  const doc = device.store.createDocument({
    id: 'doc',
    title: '片段',
    kind: 'video_note',
    mediaManifest: [item],
    contentMd:
      '![片段](media://m1)\n\n手写内容\n\n## 字幕与时间轴\n\n[00:00](#t=0) 测试字幕\n\n## 个人想法\n\n[01:00](#t=60) 手写内容',
  });
  const ensureLocal = vi.fn();
  const getExistingBlobFilePath = vi
    .fn<() => Promise<string | null>>()
    .mockResolvedValue(join(device.root, 'already-downloaded'));
  const probeMedia = vi.fn(() => Promise.resolve(ok({ hasAudio, hasVideo: true, durationSec })));
  const extractAudioSegment = vi.fn(
    async (_: string, start: number, _length: number, path: string) => {
      await writeFile(path, String(start));
      return ok(path);
    },
  );
  const extractKeyframeAt = vi.fn(async (_: string, sec: number, path: string) => {
    await writeFile(path, 'frame' + String(sec));
    return ok(path);
  });
  const checkBlobs = vi.fn((_: unknown, hashes: readonly string[]) =>
    Promise.resolve(ok({ existing: [], missing: [...hashes] })),
  );
  const uploadBlob = vi.fn(() => Promise.resolve(ok(undefined)));
  const estimateVideo = vi.fn<ClipJobsClient['estimateVideo']>((_, input) =>
    Promise.resolve({ credits: 2, steps: input.audio.length || 1, completedDocId: null }),
  );
  const analyzeVideo = vi.fn<() => Promise<ClipJobDto>>().mockResolvedValue({
    id: 'job',
    status: 'queued',
    pool: 'video',
    userId: 'alice',
    url: 'clipopo://document/doc',
    canonicalUrl: 'clipopo://document/doc',
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    targetRunner: 'cloud',
    docId: null,
    customInstruction: null,
    analysis: true,
  });
  const trackAnalysis = vi.fn();
  const service = new VideoAnalysis({
    localStore: device.store,
    tempDir,
    casStore: { getExistingBlobFilePath },
    cloudBlobResolver: { ensureLocal },
    client: { estimateVideo, analyzeVideo },
    cloudClient: { checkBlobs, uploadBlob },
    clipQueue: { trackAnalysis, pull: vi.fn() },
    ffmpegService: {
      probeMedia,
      extractAudioSegment,
      extractKeyframeAt,
    },
  });
  return {
    service,
    tempDir,
    doc,
    ensureLocal,
    getExistingBlobFilePath,
    probeMedia,
    extractAudioSegment,
    checkBlobs,
    uploadBlob,
    estimateVideo,
    analyzeVideo,
    trackAnalysis,
  };
}

it('uses the downloaded source, splits audio, waits for consent and cleans up after upload', async () => {
  const f = fixture();
  await f.service.run(action, (_, detail) => {
    expect(f.checkBlobs).not.toHaveBeenCalled();
    expect(detail).toContain('最多 2 积分');
    expect(detail).toContain('已有字幕');
    return Promise.resolve(true);
  });
  expect(f.ensureLocal).not.toHaveBeenCalled();
  expect(f.extractAudioSegment.mock.calls.map((c) => c.slice(0, 3))).toEqual([
    [join(device.root, 'already-downloaded'), 0, 1800],
    [join(device.root, 'already-downloaded'), 1800, 50],
  ]);
  expect(f.estimateVideo.mock.calls[0]?.[1]).toMatchObject({
    audio: [{ startSec: 0 }, { startSec: 1800 }],
    text: '',
    frames: [],
  });
  expect(f.uploadBlob).toHaveBeenCalledTimes(2);
  expect(f.trackAnalysis).toHaveBeenCalledOnce();
  expect(await readdir(f.tempDir)).toEqual([]);
});
it('asks before restoring settled results and never implies another paid model call', async () => {
  const f = fixture();
  f.estimateVideo.mockResolvedValueOnce({ credits: 0, steps: 1, completedDocId: null });
  await f.service.run(action, (_, detail) => {
    expect(detail).toContain('0 积分');
    expect(detail).toContain('不再调用模型');
    expect(detail).toContain('另存');
    return Promise.resolve(false);
  });
  expect(f.checkBlobs).not.toHaveBeenCalled();
  expect(f.analyzeVideo).not.toHaveBeenCalled();
});
it('cancels before extraction for long videos and before upload at the cost prompt', async () => {
  const f = fixture(7201);
  await f.service.run(action, () => Promise.resolve(false));
  expect(f.extractAudioSegment).not.toHaveBeenCalled();
  const prompt = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await f.service.run(action, prompt);
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(f.checkBlobs).not.toHaveBeenCalled();
  expect(f.analyzeVideo).not.toHaveBeenCalled();
  expect(await readdir(f.tempDir)).toEqual([]);
});
it('does not send free-form or article text, and allows visual explanation without speech', async () => {
  const f = fixture(6, false);
  expect(videoNoteMaterials({ ...f.doc, kind: 'article_clip' })).toBeUndefined();
  await expect(f.service.run(action, () => Promise.resolve(true))).rejects.toThrow('没有音轨');
  await f.service.run({ ...action, mode: 'flash' }, () => Promise.resolve(true));
  const input = f.estimateVideo.mock.calls[0]![1];
  expect(input.text).toBe('[00:00](#t=0) 测试字幕');
  expect(input.frames.length).toBeGreaterThan(0);
  expect(input.audio).toEqual([]);
});
it('stops on a workspace change during confirmation', async () => {
  const f = fixture();
  await expect(
    f.service.run(action, () => {
      device.store.setAuthSession(null);
      return Promise.resolve(true);
    }),
  ).rejects.toThrow();
  expect(f.checkBlobs).not.toHaveBeenCalled();
  expect(await readdir(f.tempDir)).toEqual([]);
});

it('opens a matching Flash result from synced subtitles without downloading the cloud video', async () => {
  const f = fixture();
  device.store.updateDocument('doc', { mediaManifest: [{ ...item, durationSec: 100 }] });
  f.getExistingBlobFilePath.mockResolvedValueOnce(null);
  f.ensureLocal.mockResolvedValue({ ok: false, message: '原片无法下载' });
  f.estimateVideo.mockResolvedValueOnce({ credits: 0, steps: 1, completedDocId: 'result' });
  const confirm = vi.fn();
  const result = await f.service.run({ ...action, mode: 'flash' }, confirm);
  expect(result?.docId).toBe('result');
  expect(f.estimateVideo.mock.calls[0]?.[1]).toMatchObject({
    sourceHash: hash,
    durationSec: 100,
    text: '[00:00](#t=0) 测试字幕',
    frames: [],
  });
  expect(f.ensureLocal).not.toHaveBeenCalled();
  expect(f.probeMedia).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(f.analyzeVideo).not.toHaveBeenCalled();
});

it.each([null, 'a'.repeat(64)])(
  'summarizes synced previews without fetching the movie (%s)',
  async (sourceHash) => {
    const f = fixture();
    await writeFile(join(device.root, 'already-downloaded'), image);
    if (sourceHash) f.getExistingBlobFilePath.mockResolvedValueOnce(null);
    device.store.updateDocument('doc', {
      mediaManifest: [
        {
          ...item,
          blobHash: sourceHash,
          status: sourceHash ? 'local' : 'remote_only',
          durationSec: 100,
        },
      ],
      contentMd:
        '![片段](media://m1)\n\n## 画面预览\n\n![画面预览 00:12](blob://' +
        hash +
        ')\n\n[00:12](#t=12)\n\n## 字幕与时间轴\n\n暂无可用字幕或转写内容。',
    });
    f.ensureLocal.mockResolvedValue({ ok: true });
    await f.service.run({ ...action, mode: 'pro' }, () => Promise.resolve(true));
    expect(f.estimateVideo.mock.calls[0]?.[1]).toMatchObject({
      text: '',
      frames: [{ hash, byteSize: image.length, startSec: 12 }],
      sourceHash,
    });
    expect(f.ensureLocal.mock.calls).toEqual([[hash]]);
    expect(f.probeMedia).not.toHaveBeenCalled();
    expect(f.uploadBlob).not.toHaveBeenCalled();
    expect(f.analyzeVideo).toHaveBeenCalledWith(
      expect.anything(),
      f.estimateVideo.mock.calls[0]?.[1],
      2,
    );
  },
);

it.each(['transcript', 'frames', 'flash'] as const)(
  'downloads the missing cloud source when %s needs the movie',
  async (mode) => {
    const f = fixture(100);
    device.store.updateDocument('doc', {
      mediaManifest: [{ ...item, durationSec: 100 }],
      ...(mode === 'flash' ? { contentMd: '![片段](media://m1)' } : {}),
    });
    f.getExistingBlobFilePath.mockResolvedValueOnce(null);
    f.ensureLocal.mockResolvedValue({ ok: true });
    await f.service.run({ ...action, mode }, () => Promise.resolve(false));
    expect(f.ensureLocal).toHaveBeenCalledWith(hash, { forceRetry: true });
    expect(f.probeMedia).toHaveBeenCalledOnce();
    expect(f.estimateVideo).toHaveBeenCalledOnce();
  },
);
