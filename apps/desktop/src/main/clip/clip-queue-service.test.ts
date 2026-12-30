import { rmSync } from 'node:fs';
import type { ClipJobDto, ListClipJobsResponse } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipQueueUpdateEventSchema, type ClipQueueUpdateEvent } from '../../shared/ipc.js';
import { ClipJobsClient } from '../sync/clip-jobs-client.js';
import { createDevice, doc, user } from '../sync/test-device.js';
import { testDocumentWriter } from '../test-document-writer.js';
import { ClipQueueService } from './clip-queue-service.js';

const url = 'https://example.org/story';
const now = '2026-12-09T19:27:00Z';
const base = {
  id: 'job',
  userId: 'alice',
  url,
  canonicalUrl: url,
  targetRunner: 'cloud' as const,
  pool: 'article' as const,
  customInstruction: null,
  docId: null,
  createdAt: now,
  updatedAt: now,
};
const queued: ClipJobDto = { ...base, status: 'queued' };
const completed: ClipJobDto = { ...base, status: 'completed', docId: 'doc-1' };
const failed: ClipJobDto = {
  ...base,
  status: 'failed',
  errorCode: 'INVALID_INPUT',
  errorMessage: '没有可提取的正文',
  failedStage: 'extracting',
};
const saved = doc(1, {
  kind: 'article_clip',
  folderPath: 'A/B',
  sourceUrl: url,
  mediaManifest: [
    { id: 'm1', kind: 'video', sourceUrl: 'https://example.org/video.mp4', status: 'remote_only' },
    {
      id: 'm2',
      kind: 'embed',
      sourceUrl: 'https://example.org/decorative',
      status: 'remote_only',
      role: 'decorative',
    },
  ],
});

describe('Server clip job feed', () => {
  let device: ReturnType<typeof createDevice>;
  let queue: ClipQueueService;
  const client = {
    submit: vi.fn<ClipJobsClient['submit']>(),
    list: vi.fn<ClipJobsClient['list']>(),
    get: vi.fn<ClipJobsClient['get']>(),
    cancel: vi.fn<ClipJobsClient['cancel']>(),
  };
  const changes: ClipQueueUpdateEvent[] = [];
  const onEmbeddedVideo = vi.fn();
  beforeEach(() => {
    vi.resetAllMocks();
    changes.length = 0;
    device = createDevice();
    client.submit.mockResolvedValue({ code: 'ACCEPTED', job: queued });
    const { store, engine, cas } = device;
    queue = new ClipQueueService({
      localStore: store,
      runner: {
        verificationFor: () => undefined,
        cancel: vi.fn(),
        start: vi.fn(),
        dispose: vi.fn(),
        resetWorkspace: vi.fn(),
      },
      syncEngine: engine,
      client,
      repair: {
        localStore: store,
        documents: testDocumentWriter(store),
        casStore: cas,
        imageFetcher: { fetchImage: vi.fn() },
      },
      onUpdate: (event) => changes.push(ClipQueueUpdateEventSchema.parse(event)),
      onEmbeddedVideo,
    });
  });
  afterEach(() => {
    queue.dispose();
    device.store.close();
    rmSync(device.root, { recursive: true, force: true });
  });
  it('reads the actual committed document before notifying once, and only archives content videos', async () => {
    const added = await queue.enqueue({ urls: [url, url] });
    expect(added).toMatchObject({
      enqueued: [{ id: 'job', status: 'queued' }],
      skippedDuplicates: 1,
    });
    expect(client.submit).toHaveBeenCalledWith(expect.anything(), {
      url,
      targetRunner: 'desktop',
      targetDeviceId: 'laptop',
    });
    expect(device.store.listDocuments()).toEqual([]);
    client.list.mockResolvedValue({ jobs: [completed], nextCursor: null });
    await expect(queue.refresh()).rejects.toThrow('尚未同步');
    expect(queue.listTasks()).toHaveLength(1);
    device.commit(saved);
    await queue.refresh();
    await queue.refresh();
    expect(changes.filter((e) => e.completed)).toEqual([
      { tasks: [], completed: { taskId: 'job', docId: saved.id, title: saved.title } },
    ]);
    expect(onEmbeddedVideo).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: saved.id }),
      'm1',
    );
  });
  it('pulls the restricted document title and keeps its source in the waiting task', async () => {
    device.commit(saved);
    client.list.mockResolvedValue({
      jobs: [{ ...base, status: 'waiting_human', docId: saved.id, gateReason: 'login_required' }],
      nextCursor: null,
    });
    await queue.refresh();
    expect(queue.listTasks()).toMatchObject([
      { stage: 'waiting_user', displayTitle: saved.title, url },
    ]);
    expect(onEmbeddedVideo).not.toHaveBeenCalled();
  });

  it('reports failures and waits for an explicit retry instead of writing a local fallback', async () => {
    await queue.enqueue({ urls: [url], saveAsNew: true });
    client.list.mockResolvedValue({ jobs: [failed], nextCursor: null });
    await queue.refresh();
    expect(queue.listTasks()).toMatchObject([
      { status: 'failed', failedStage: 'extracting', error: '提取正文失败，没有可提取的正文' },
    ]);
    expect(device.store.listDocuments()).toHaveLength(0);
    expect(client.submit).toHaveBeenCalledOnce();
    client.submit.mockResolvedValueOnce({ code: 'ACCEPTED', job: { ...queued, id: 'retry' } });
    await queue.retryTask('job');
    expect(client.submit.mock.calls[1]?.[1]).toMatchObject({ saveAsNew: true });
    expect(queue.listTasks().map((t) => t.id)).toEqual(['retry']);
  });
  it('supports existing, copy and overwrite without turning one into another', async () => {
    device.commit(saved);
    client.submit.mockResolvedValueOnce({ code: 'DUPLICATE_BOOKMARK', docId: saved.id });
    expect((await queue.enqueue({ urls: [url] })).duplicates).toEqual([{ url, docId: saved.id }]);
    expect(device.store.getCloudDocument(saved.id)?.syncSeq).toBe(1);
    await queue.enqueueReparse({ docId: saved.id, mode: 'full', targetMode: 'overwrite' });
    await queue.enqueueReparse({ docId: saved.id, mode: 'full', targetMode: 'copy' });
    expect(client.submit.mock.calls[1]?.[1]).toEqual({
      url,
      targetRunner: 'desktop',
      targetDeviceId: 'laptop',
      overwriteDocId: saved.id,
    });
    expect(client.submit.mock.calls[2]?.[1]).toEqual({
      url,
      targetRunner: 'desktop',
      targetDeviceId: 'laptop',
      saveAsNew: true,
      folderPath: 'A/B',
    });
  });
  it('retains accepted URLs when another request or the duplicate lookup fails', async () => {
    client.submit
      .mockResolvedValueOnce({ code: 'DUPLICATE_BOOKMARK', docId: 'missing' })
      .mockRejectedValueOnce(new Error('offline'));
    const result = await queue.enqueue({ urls: [url, url + '2', url + '3'] });
    expect(result.enqueued).toHaveLength(1);
    expect(result.failed?.map((f) => f.url).sort()).toEqual([url, url + '2']);
    expect(result.duplicates).toEqual([]);
  });
  it('covers older pages after restart and follows an active job outside the newest page until canceled', async () => {
    const first = { ...completed, id: 'latest' };
    client.list
      .mockResolvedValueOnce({ jobs: [first], nextCursor: 'latest' })
      .mockResolvedValueOnce({ jobs: [queued], nextCursor: null });
    await queue.refresh();
    expect(client.list.mock.calls[1]?.[1]).toBe('latest');
    expect(queue.listTasks()[0]?.id).toBe('job');
    client.list.mockResolvedValue({ jobs: [first], nextCursor: 'latest' });
    client.get.mockResolvedValue({
      ...base,
      status: 'waiting_human',
      gateReason: 'login_required',
    });
    await queue.refresh();
    expect(client.list).toHaveBeenCalledTimes(3);
    expect(queue.listTasks()).toMatchObject([{ stage: 'waiting_user' }]);
    client.cancel.mockResolvedValue({ ...base, status: 'canceled' });
    await queue.cancelTask('job');
    expect(client.cancel).toHaveBeenCalledWith(expect.anything(), 'job');
    expect(queue.listTasks()).toEqual([]);
  });
  it('follows a video on older pages into its first AI hold and waits for a matching cancellation', async () => {
    const video = { ...base, pool: 'video' as const };
    const first = { ...completed, id: 'latest' };
    client.list
      .mockResolvedValueOnce({ jobs: [first, { ...video, status: 'queued' }], nextCursor: null })
      .mockResolvedValue({ jobs: [first], nextCursor: 'latest' });
    await queue.refresh();
    expect(queue.listTasks()).toEqual([]);
    const credits = { estimated: 12, reserved: 9, consumed: 2, activeService: 'pro' as const };
    client.get.mockResolvedValue({ ...video, status: 'processing_ai', credits });
    await queue.refresh();
    expect(changes.at(-1)?.tasks).toMatchObject([
      { id: 'job', stage: 'processing_ai', credits, message: '正在使用 Pro 总结内容' },
    ]);
    client.cancel
      .mockResolvedValueOnce({ ...video, id: 'other', status: 'canceled' })
      .mockResolvedValue({ ...video, status: 'canceled' });
    await expect(queue.cancelTask('job')).rejects.toThrow('无法取消');
    expect(queue.listTasks()).toHaveLength(1);
    await queue.cancelTask('job');
    expect(queue.listTasks()).toEqual([]);
    expect(client.submit).not.toHaveBeenCalled();
  });

  it('does not discard a completion that raced a cancel request', async () => {
    await queue.enqueue({ urls: [url] });
    device.commit(saved);
    client.cancel.mockResolvedValueOnce(completed);
    await expect(queue.cancelTask('job')).rejects.toThrow('无法取消');
    client.list.mockResolvedValue({ jobs: [completed], nextCursor: null });
    await queue.refresh();
    expect(changes.at(-1)?.completed?.docId).toBe('doc-1');
  });

  it('never publishes a response after switching accounts', async () => {
    const deferred = Promise.withResolvers<ListClipJobsResponse>();
    client.list.mockReturnValueOnce(deferred.promise);
    const pending = queue.refresh();
    device.store.setAuthSession(user('bob'));
    queue.resetWorkspace();
    deferred.resolve({ jobs: [queued], nextCursor: null });
    await expect(pending).rejects.toThrow();
    expect(queue.listTasks()).toEqual([]);
  });
  it('uses the authenticated clip-jobs routes and validates the response', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ ok: true, traceId: '1', value: { code: 'ACCEPTED', job: queued } }),
      )
      .mockResolvedValueOnce(
        Response.json({ ok: true, traceId: '2', value: { jobs: [queued], nextCursor: null } }),
      )
      .mockResolvedValueOnce(
        Response.json({ ok: true, traceId: '3', value: { job: { ...base, status: 'canceled' } } }),
      )
      .mockResolvedValueOnce(
        Response.json({ ok: true, traceId: '4', value: { job: { status: 'unknown' } } }),
      );
    const api = new ClipJobsClient(fetchImpl);
    const scope = { session: user('alice'), signal: device.store.workspaceSignal };
    await api.submit(scope, { url, targetRunner: 'cloud' });
    await api.list(scope, 'job/1');
    await api.cancel(scope, 'job/1');
    await expect(api.get(scope, 'job/1')).rejects.toThrow('Malformed server envelope');
    expect(fetchImpl.mock.calls.map(([href, init]) => [href, init?.method])).toEqual([
      ['https://sync.example.com/v1/clip-jobs', 'POST'],
      ['https://sync.example.com/v1/clip-jobs?limit=100&cursor=job%2F1', 'GET'],
      ['https://sync.example.com/v1/clip-jobs/job%2F1/cancel', 'POST'],
      ['https://sync.example.com/v1/clip-jobs/job%2F1', 'GET'],
    ]);
    expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get('authorization')).toBe(
      'Bearer alice',
    );
  });
});
