import { rmSync } from 'node:fs';
import { MAX_CLOUD_BLOB_BYTES, ok, type ClipJobDto, type CloudDocument } from '@clipopo/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runLocalBlobGc } from '../storage/blob-gc.js';
import { toByteStream } from '../storage/cas-blob-store.js';
import { RunnerClient } from '../sync/runner-client.js';
import { createDevice, doc, user } from '../sync/test-device.js';
import { testDocumentWriter } from '../test-document-writer.js';
import { VideoPlayback } from '../video/job-playback.js';
import { releaseArchivedVideoFromDocument } from '../video/release-video.js';
import { ClipQueueService } from './clip-queue-service.js';
import { executeVideo, type VideoCollector } from './execute-video.js';

const url = 'https://www.bilibili.com/video/BV1xx411c7mD?p=2';
const media = {
  id: 'v1',
  kind: 'video' as const,
  sourceUrl: url,
  status: 'remote_only' as const,
  durationSec: 90,
  blobHash: null,
};
const note = doc(1, {
  kind: 'video_note',
  sourceUrl: url,
  contentMd: '![课程](media://v1)',
  mediaManifest: [media],
});
const lease = {
  jobId: 'capture',
  ownerId: 'device:laptop',
  leaseId: 'lease',
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};
const job = {
  id: lease.jobId,
  userId: note.userId,
  url,
  canonicalUrl: url,
  pool: 'video',
  targetRunner: 'auto',
  status: 'leased',
  createdAt: note.createdAt,
  updatedAt: note.updatedAt,
  customInstruction: null,
  docId: null,
  lease,
} satisfies ClipJobDto;
const completed = { ...job, status: 'completed', docId: note.id } satisfies ClipJobDto;
const canceled = { ...job, status: 'canceled' } satisfies ClipJobDto;
const failed = { ...job, status: 'failed', errorCode: 'CONFLICT' } satisfies ClipJobDto;
const list = vi.fn();
const onUpdate = vi.fn();
let device: ReturnType<typeof createDevice>;
let queue: ClipQueueService;
let hash: string;
const account = () => ({
  session: device.store.requireAuthSession(),
  signal: device.store.workspaceSignal,
});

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
    client: { list, submit: vi.fn(), get: vi.fn(), cancel: vi.fn().mockResolvedValue(canceled) },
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
  const file = await device.cas.ingest({
    kind: 'byte_stream',
    mimeType: 'video/mp4',
    stream: toByteStream(new Uint8Array(MAX_CLOUD_BLOB_BYTES + 1)),
  });
  if (!file.ok) throw new Error(file.error.message);
  hash = file.value.hash;
  list.mockResolvedValue({ jobs: [completed], nextCursor: null });
  queue = startQueue();
});

afterEach(() => {
  queue.dispose();
  device.engine.stop();
  device.store.close();
  rmSync(device.root, { recursive: true, force: true });
});

function gc() {
  return runLocalBlobGc({
    localStore: device.store,
    casStore: device.cas,
    logger: device.logger,
    gracePeriodMs: 0,
  });
}

async function capture(result?: ClipJobDto, overwriteVersion?: number) {
  const { store, cas } = device;
  const network = vi.fn();
  const client = new RunnerClient(network);
  const stop = new AbortController();
  const collectVideo = vi.fn<VideoCollector>().mockResolvedValue(
    ok({
      asset: {
        ...media,
        status: 'local',
        blobHash: hash,
        sourceUrl: 'https://cdn.example.com/video',
      },
      segments: [{ startSec: 3, endSec: 6, text: '字幕' }],
      frames: [],
    }),
  );
  const checkpoint = vi.spyOn(client, 'checkpoint').mockImplementation(async () => {
    expect((await gc()).removedCount).toBe(0);
    return { saved: true };
  });
  const complete = vi.spyOn(client, 'complete').mockImplementation(() => {
    if (result) return Promise.resolve(result);
    stop.abort();
    return Promise.reject(new Error('lease expired'));
  });
  const returned = await executeVideo(
    { client, cas, localStore: store, collectVideo },
    { ...account(), signal: AbortSignal.any([stop.signal, store.workspaceSignal]) },
    {
      job: overwriteVersion ? { ...job, overwriteDocId: note.id } : job,
      lease,
      checkpoints: overwriteVersion
        ? [{ jobId: job.id, stepName: 'video_request', overwriteVersion, longConfirmed: false }]
        : [],
      egress: { mode: 'direct', proxyGroup: null },
    },
  );
  expect(checkpoint.mock.calls[0]?.[2]).toMatchObject({
    stepName: 'video_capture',
    url,
    blobHash: null,
  });
  expect(JSON.stringify(checkpoint.mock.calls[0]?.[2])).not.toContain(hash);
  expect(complete).toHaveBeenCalledOnce();
  expect(network).not.toHaveBeenCalled();
  return returned;
}

it('keeps an original through lease expiry, restart and a missed pull until another runner commits', async () => {
  await capture();
  queue.dispose();
  onUpdate.mockClear();
  queue = startQueue();
  await expect(queue.refresh()).rejects.toThrow('文档尚未同步');
  expect((await gc()).removedCount).toBe(0);
  expect(onUpdate).not.toHaveBeenCalled();
  device.commit(note);
  await queue.refresh();
  expect(onUpdate).toHaveBeenCalledOnce();
  expect(device.store.getDocument(note.id)?.mediaManifest[0]?.blobHash).toBe(hash);
  expect(device.store.getCloudDocument(note.id)?.mediaManifest[0]?.blobHash).toBeNull();
  expect(device.store.getCloudDocument(note.id)?.assetHashes).toEqual([]);
  expect(device.requests.some((r) => r.includes('/blobs/'))).toBe(false);
  expect((await gc()).removedCount).toBe(0);
  const { store, cas, logger } = device;
  const released = await releaseArchivedVideoFromDocument(
    { localStore: store, casStore: cas, logger, documents: testDocumentWriter(store) },
    { docId: note.id, mediaId: media.id, action: 'local', expectedHash: hash },
  );
  expect(released.ok).toBe(true);
  expect(await cas.getBlobSize(hash)).toBeNull();
  await queue.refresh();
  expect(onUpdate).toHaveBeenCalledOnce();
});

it('retries a local completion after sync failure and keeps the original isolated across workspaces', async () => {
  expect(await capture(completed)).toEqual({ docId: note.id, mappings: [] });
  const { store, engine } = device;
  for (const other of [user('bob'), { ...user('alice'), serverUrl: 'https://other.example.org' }]) {
    store.setAuthSession(other);
    queue.resetWorkspace();
    store.applyRemoteDocument({ ...note, userId: other.user.id });
    list.mockResolvedValueOnce({
      jobs: [{ ...completed, userId: other.user.id }],
      nextCursor: null,
    });
    await queue.refresh();
    expect(store.getDocument(note.id)?.mediaManifest[0]?.blobHash).toBeNull();
    expect((await gc()).removedCount).toBe(0);
  }
  store.setAuthSession(user('alice'));
  queue.resetWorkspace();
  device.commit(note);
  vi.spyOn(engine, 'syncNow').mockRejectedValueOnce(new Error('offline'));
  await expect(queue.refresh()).rejects.toThrow('offline');
  expect((await gc()).removedCount).toBe(0);
  await queue.refresh();
  expect(store.getDocument(note.id)?.mediaManifest[0]?.blobHash).toBe(hash);
});

it('discards terminal handoffs on this or another device and releases the unreferenced file', async () => {
  const { store } = device;
  await capture(failed);
  expect(store.getReferencedBlobHashesAllAccounts().has(hash)).toBe(false);
  for (const terminal of [failed, canceled]) {
    await capture();
    list.mockResolvedValueOnce({ jobs: [terminal], nextCursor: null });
    await queue.refresh();
    expect(store.getReferencedBlobHashesAllAccounts().has(hash)).toBe(false);
  }
  await capture();
  await queue.cancelTask(job.id);
  expect((await gc()).removedCount).toBe(1);
  expect(await device.cas.getBlobSize(hash)).toBeNull();
});

it('waits for the committed revision when a pull still contains the previous note', async () => {
  device.store.applyRemoteDocument(note);
  await capture(undefined, note.version);
  await expect(queue.refresh()).rejects.toThrow('文档尚未同步');
  expect(device.store.getDocument(note.id)?.mediaManifest[0]?.blobHash).toBeNull();
  expect((await gc()).removedCount).toBe(0);
  device.commit({ ...note, version: 2, syncSeq: 2 });
  await queue.refresh();
  expect(device.store.getDocument(note.id)?.mediaManifest[0]?.blobHash).toBe(hash);
});

it('checks the returned note, media and original before attaching, without replacing newer bytes', async () => {
  const { store, cas } = device;
  const playback = new VideoPlayback(store, cas);
  const another = 'b'.repeat(64);
  const patches: Partial<CloudDocument>[] = [
    { sourceUrl: url + '3' },
    { mediaManifest: [{ ...media, sourceUrl: url + '3' }] },
    { mediaManifest: [{ ...media, id: 'v2' }] },
    { mediaManifest: [{ ...media, kind: 'audio' }] },
    { mediaManifest: [{ ...media, durationSec: 180 }] },
    { mediaManifest: [{ ...media, posterBlobHash: another }] },
    { mediaManifest: [{ ...media, blobHash: another, status: 'local' }] },
    { contentMd: '已删除媒体' },
    { deletedAt: new Date().toISOString() },
  ];
  let seq = 0;
  for (const patch of patches) {
    await capture();
    device.commit({ ...note, ...patch, syncSeq: ++seq });
    await queue.refresh();
    expect(store.getDocument(note.id)?.mediaManifest[0]?.blobHash).not.toBe(hash);
    expect(playback.pending(account(), job)).toBeUndefined();
  }
  await capture();
  store.applyRemoteDocument({ ...note, syncSeq: seq + 1 });
  store.rememberLocalMedia(note.id, media.id, url, another);
  await queue.refresh();
  expect(store.getDocument(note.id)?.mediaManifest[0]?.blobHash).toBe(another);
});
