import { rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_CLOUD_BLOB_BYTES, ok, type ClipJobDto } from '@clipopo/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toByteStream } from '../storage/cas-blob-store.js';
import { prepareDocumentAssets } from '../sync/document-assets.js';
import { createDevice, doc, hash, image, user } from '../sync/test-device.js';
import { testDocumentWriter } from '../test-document-writer.js';
import { releaseArchivedVideoFromDocument } from '../video/release-video.js';
import { VideoAnalysis } from '../video/video-analysis.js';
import { ClipQueueService } from './clip-queue-service.js';

const media = {
  kind: 'video' as const,
  id: 'm2',
  sourceUrl: 'https://example.org/movie',
  status: 'remote_only' as const,
  blobHash: null,
};
const original = doc(1, {
  kind: 'article_clip',
  contentMd: '正文\n\n![视频](media://m2)',
  sourceUrl: 'https://example.org/story',
  mediaManifest: [media],
});
const copy = doc(3, {
  id: 'copy',
  kind: 'video_note',
  sourceUrl: original.sourceUrl,
  contentMd: '![视频](media://m2)\n\n## 语音转写与时间轴',
  mediaManifest: [media],
});
const source = {
  docId: original.id,
  id: media.id,
  kind: media.kind,
  sourceUrl: media.sourceUrl,
  hash,
};
const queued = {
  id: 'analysis-id',
  userId: original.userId,
  url: original.sourceUrl!,
  canonicalUrl: original.sourceUrl!,
  pool: 'video',
  targetRunner: 'cloud',
  analysis: true,
  status: 'queued',
  createdAt: original.createdAt,
  updatedAt: original.updatedAt,
  customInstruction: null,
  docId: null,
} satisfies ClipJobDto;
const completed = { ...queued, status: 'completed', docId: copy.id } satisfies ClipJobDto;

let device: ReturnType<typeof createDevice>;
let queue: ClipQueueService;
const list = vi.fn();
const onUpdate = vi.fn();

function startQueue() {
  const { store, cas, engine } = device;
  return new ClipQueueService({
    localStore: store,
    runner: {
      verificationFor: () => undefined,
      cancel: vi.fn(),
      start: vi.fn(),
      dispose: vi.fn(),
      resetWorkspace: vi.fn(),
    },
    syncEngine: engine,
    client: { list, submit: vi.fn(), get: vi.fn(), cancel: vi.fn() },
    repair: {
      localStore: store,
      casStore: cas,
      documents: testDocumentWriter(store),
      imageFetcher: { fetchImage: vi.fn() },
    },
    onUpdate,
    onEmbeddedVideo: vi.fn(),
  });
}
beforeEach(async () => {
  vi.resetAllMocks();
  device = createDevice();
  device.store.setMirrorConfig({ enabled: false, targetDir: '' });
  device.store.applyRemoteDocument(original);
  device.store.rememberLocalMedia(original.id, media.id, media.sourceUrl, hash);
  await device.cas.ingest({
    kind: 'byte_stream',
    mimeType: 'video/mp4',
    stream: toByteStream(image),
  });
  device.commit(copy);
  list.mockResolvedValue({ jobs: [completed], nextCursor: null });
  queue = startQueue();
});
afterEach(() => {
  queue.dispose();
  device.engine.stop();
  device.store.close();
  rmSync(device.root, { recursive: true, force: true });
});

function release(docId: string) {
  const { store, cas, logger } = device;
  return releaseArchivedVideoFromDocument(
    { localStore: store, casStore: cas, documents: testDocumentWriter(store), logger },
    { docId, mediaId: media.id, action: 'local', expectedHash: hash },
  );
}

function runAnalysis(replay: boolean) {
  const client = {
    estimateVideo: vi
      .fn()
      .mockResolvedValue({ credits: 1, steps: 1, completedDocId: replay ? copy.id : null }),
    analyzeVideo: vi.fn().mockResolvedValue(queued),
  };
  const service = new VideoAnalysis({
    localStore: device.store,
    casStore: device.cas,
    cloudBlobResolver: { ensureLocal: vi.fn() },
    cloudClient: {
      checkBlobs: vi.fn().mockResolvedValue(ok({ existing: [], missing: [] })),
      uploadBlob: vi.fn(),
    },
    clipQueue: queue,
    client,
    tempDir: join(device.root, 'video'),
    ffmpegService: {
      probeMedia: vi
        .fn()
        .mockResolvedValue(ok({ durationSec: 10, hasAudio: true, hasVideo: true })),
      extractKeyframeAt: vi.fn(),
      extractAudioSegment: async (_path, _start, _seconds, out) => {
        await writeFile(out, 'audio');
        return ok(out);
      },
    },
  });
  const confirm = vi.fn().mockResolvedValue(true);
  const request = service.run(
    { docId: original.id, mediaId: media.id, mode: 'transcript' },
    confirm,
  );
  return { request, confirm, client };
}

it('links a large article movie to a separate note after a restart without uploading or copying it', async () => {
  const { store, cas } = device;
  const data = new Uint8Array(MAX_CLOUD_BLOB_BYTES + 1);
  data[data.length - 1] = 47;
  const file = await cas.ingest({
    kind: 'byte_stream',
    mimeType: 'video/mp4',
    stream: toByteStream(data),
  });
  if (!file.ok) throw new Error(file.error.message);
  const large = file.value.hash;
  const cloud = { checkBlobs: vi.fn(), uploadBlob: vi.fn() };
  const assets = await prepareDocumentAssets(
    cloud,
    cas,
    { session: store.requireAuthSession(), signal: store.workspaceSignal },
    [{ ...media, blobHash: large, status: 'local' }],
    original.contentMd,
  );
  expect(assets.hashes).toEqual([]);
  expect(cloud.checkBlobs).not.toHaveBeenCalled();
  expect(cloud.uploadBlob).not.toHaveBeenCalled();
  for (const entry of assets.mappings)
    store.rememberLocalMedia(original.id, entry.id, entry.sourceUrl, entry.hash);
  const { request } = runAnalysis(false);
  await expect(request).resolves.toMatchObject({ docId: null });
  queue.dispose();
  queue = startQueue();
  await queue.refresh();
  expect(onUpdate.mock.calls.at(-1)?.[0]).toMatchObject({ completed: { docId: copy.id } });
  expect(store.getDocument(copy.id)?.mediaManifest[0]?.blobHash).toBe(large);
  expect(store.getCloudDocument(copy.id)?.mediaManifest[0]?.blobHash).toBeNull();
  expect(store.getCloudDocument(copy.id)?.assetHashes).toEqual([]);
  expect(store.listAllBlobs().filter((b) => b.hash === large)).toHaveLength(1);
  const range = await cas.openStream(large, {
    start: data.length - 1,
    endInclusive: data.length - 1,
  });
  if (!range.ok) throw new Error(range.error.message);
  const bytes: number[] = [];
  for await (const chunk of range.value) bytes.push(...chunk);
  expect(bytes).toEqual([47]);
  expect(device.requests.some((r) => r.includes('/blobs/'))).toBe(false);
});

it('keeps the local movie when an edit makes an immediately completed analysis save a copy', async () => {
  device.store.applyRemoteDocument({
    ...original,
    kind: 'video_note',
    contentMd: '用户编辑',
    version: 2,
    syncSeq: 2,
  });
  await queue.trackAnalysis(completed, source);
  expect(device.store.getDocument(copy.id)?.mediaManifest[0]?.blobHash).toBe(hash);
  expect(device.store.getDocument(original.id)?.contentMd).toBe('用户编辑');
});

it('opens a previously computed result without submitting, and honors later release of that copy', async () => {
  const { request, client, confirm } = runAnalysis(true);
  await expect(request).resolves.toMatchObject({ docId: copy.id });
  expect(client.analyzeVideo).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(device.store.getDocument(copy.id)?.mediaManifest[0]?.blobHash).toBe(hash);
  await expect(release(copy.id)).resolves.toMatchObject({ ok: true });
  await runAnalysis(true).request;
  expect(device.store.getDocument(copy.id)?.mediaManifest[0]?.blobHash).toBeNull();
  expect(device.store.getDocument(original.id)?.mediaManifest[0]?.blobHash).toBe(hash);
});

it('never borrows a movie released on the original, even if another document keeps its bytes', async () => {
  await queue.trackAnalysis(queued, source);
  device.store.applyRemoteDocument({ ...original, id: 'retained' });
  device.store.rememberLocalMedia('retained', media.id, media.sourceUrl, hash);
  await expect(release(original.id)).resolves.toMatchObject({ ok: true });
  await queue.refresh();
  expect(await device.cas.getBlobSize(hash)).toBeGreaterThan(0);
  expect(device.store.getDocument(copy.id)?.mediaManifest[0]?.blobHash).toBeNull();
});

it.each(['source', 'target', 'cloud', 'new local', 'missing file', 'removed reference'])(
  'skips obsolete or unavailable mappings (%s)',
  async (reason) => {
    const { store } = device;
    await queue.trackAnalysis(queued, source);
    const replacement = { ...media, sourceUrl: 'https://example.org/other' };
    if (reason === 'source') store.updateDocument(original.id, { mediaManifest: [replacement] });
    if (reason === 'target') device.commit({ ...copy, mediaManifest: [replacement] });
    if (reason === 'cloud')
      device.commit({
        ...copy,
        mediaManifest: [{ ...media, status: 'local', blobHash: 'b'.repeat(64) }],
      });
    if (reason === 'removed reference') device.commit({ ...copy, contentMd: '已移除视频' });
    if (reason === 'new local') {
      store.applyRemoteDocument(copy);
      store.rememberLocalMedia(copy.id, media.id, media.sourceUrl, 'b'.repeat(64));
    }
    if (reason === 'missing file') await device.cas.remove(hash);
    await queue.refresh();
    expect(store.getDocument(copy.id)?.mediaManifest[0]?.blobHash).toBe(
      ['cloud', 'new local'].includes(reason) ? 'b'.repeat(64) : null,
    );
  },
);

it.each(['other server', 'other user'])('isolates pending playback from the %s', async (reason) => {
  const { store } = device;
  await queue.trackAnalysis(queued, source);
  const other =
    reason === 'other user'
      ? user('bob')
      : { ...user('alice'), serverUrl: 'https://other.example.org' };
  store.setAuthSession(other);
  queue.resetWorkspace();
  store.applyRemoteDocument({ ...original, userId: other.user.id });
  store.rememberLocalMedia(original.id, media.id, media.sourceUrl, hash);
  store.applyRemoteDocument({ ...copy, userId: other.user.id });
  list.mockResolvedValueOnce({ jobs: [{ ...completed, userId: other.user.id }], nextCursor: null });
  await queue.refresh();
  expect(store.getDocument(copy.id)?.mediaManifest[0]?.blobHash).toBeNull();
  store.setAuthSession(user('alice'));
  queue.resetWorkspace();
  await queue.refresh();
  expect(store.getDocument(copy.id)?.mediaManifest[0]?.blobHash).toBe(hash);
});

it('forgets a canceled handoff even if another device later retries the same analysis', async () => {
  await queue.trackAnalysis(queued, source);
  list.mockResolvedValueOnce({ jobs: [{ ...queued, status: 'canceled' }], nextCursor: null });
  await queue.refresh();
  queue.resetWorkspace();
  device.store.applyRemoteDocument(copy);
  await queue.refresh();
  expect(device.store.getDocument(copy.id)?.mediaManifest[0]?.blobHash).toBeNull();
});

it('stops an in-flight completion if the account changes during the file check', async () => {
  await queue.trackAnalysis(queued, source);
  const { store, cas } = device;
  vi.spyOn(cas, 'getBlobSize').mockImplementationOnce(() => {
    store.setAuthSession(user('bob'));
    queue.resetWorkspace();
    store.applyRemoteDocument({ ...copy, userId: 'bob' });
    store.applyRemoteDocument({ ...original, userId: 'bob' });
    store.rememberLocalMedia(original.id, media.id, media.sourceUrl, hash);
    return Promise.resolve(image.length);
  });
  await expect(queue.refresh()).rejects.toThrow();
  expect(store.getDocument(copy.id)?.mediaManifest[0]?.blobHash).toBeNull();
});
