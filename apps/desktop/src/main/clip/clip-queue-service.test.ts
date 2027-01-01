import { createClipTraceRecorder, type ClipTraceRecorder } from '../diagnostics/trace-recorder.js';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import type { ClipJobDto, ListClipJobsResponse } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipQueueUpdateEventSchema, type ClipQueueUpdateEvent } from '../../shared/ipc.js';
import { ClipJobsClient } from '../sync/clip-jobs-client.js';
import { createDevice, doc, user } from '../sync/test-device.js';
import { testDocumentWriter } from '../test-document-writer.js';
import { ClipQueueService } from './clip-queue-service.js';
import type { DesktopRunner } from './desktop-runner.js';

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
  let traceRecorder: ClipTraceRecorder;
  let queue: ClipQueueService;
  const client = {
    submit: vi.fn<ClipJobsClient['submit']>(),
    list: vi.fn<ClipJobsClient['list']>(),
    get: vi.fn<ClipJobsClient['get']>(),
    cancel: vi.fn<ClipJobsClient['cancel']>(),
  };
  const changes: ClipQueueUpdateEvent[] = [];
  const verificationFor = vi.fn<DesktopRunner['verificationFor']>();
  const onEmbeddedVideo = vi.fn();
  beforeEach(() => {
    vi.resetAllMocks();
    changes.length = 0;
    device = createDevice();
    client.submit.mockResolvedValue({ code: 'ACCEPTED', job: queued });
    const { store, engine, cas } = device;
    traceRecorder = createClipTraceRecorder({
      rootDir: join(device.root, 'traces'),
      logger: device.logger,
    });
    queue = new ClipQueueService({
      localStore: store,
      runner: {
        verificationFor,
        cancel: vi.fn(),
        start: vi.fn(),
        dispose: vi.fn(),
        resetWorkspace: vi.fn(),
      },
      syncEngine: engine,
      client,
      repair: {
        traceRecorder,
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
  it('publishes close and reopen even without a server revision change', async () => {
    const lease = { ownerId: 'device:laptop', expiresAt: now };
    client.list.mockResolvedValue({
      jobs: [{ ...base, status: 'capturing', lease }],
      nextCursor: null,
    });
    for (const pageClosed of [false, true, true, false]) {
      verificationFor.mockReturnValue({ expiresAt: now, pageClosed, pageError: undefined });
      await queue.refresh();
    }
    expect(changes.map((event) => event.tasks[0]?.verificationPageClosed)).toEqual([
      false,
      true,
      false,
    ]);
    expect(changes[1]?.tasks[0]?.message).toContain('已看到正文了吗');
    verificationFor.mockReturnValue({ expiresAt: now, pageClosed: true, pageError: '网页未就绪' });
    await queue.refresh();
    expect(queue.listTasks()[0]).toMatchObject({
      stage: 'waiting_user',
      error: '网页未就绪',
      message: '网页未就绪',
    });
    verificationFor.mockReturnValue({ expiresAt: now, pageClosed: true, pageError: undefined });
    await queue.refresh();
    expect(queue.listTasks()[0]?.error).toBeNull();
    expect(client.submit).not.toHaveBeenCalled();
  });

  it('only hides the dismissed failure for its own workspace and revision after restart', async () => {
    client.list.mockResolvedValue({ jobs: [failed], nextCursor: null });
    await queue.refresh();
    queue.dismissTask(failed.id);
    queue.resetWorkspace();
    await queue.refresh();
    expect(queue.listTasks()).toHaveLength(0);
    device.store.setAuthSession(user('bob'));
    queue.resetWorkspace();
    await queue.refresh();
    expect(queue.listTasks()).toHaveLength(1);
    device.store.setAuthSession(user('alice'));
    queue.resetWorkspace();
    client.list.mockResolvedValue({
      jobs: [{ ...failed, updatedAt: '2026-12-10T19:27:00Z' }],
      nextCursor: null,
    });
    await queue.refresh();
    expect(queue.listTasks()).toHaveLength(1);
  });

  it('records a server failure once without inventing local capture steps', async () => {
    const savedTrace = vi.spyOn(traceRecorder, 'record');
    client.list.mockResolvedValue({
      jobs: [{ ...failed, url: url + '?token=private' }],
      nextCursor: null,
    });
    await queue.refresh();
    queue.resetWorkspace();
    await queue.refresh();
    expect(savedTrace).toHaveBeenCalledOnce();
    const trace = await traceRecorder.findTrace({ taskId: failed.id });
    expect(trace?.record).toMatchObject({
      outcome: 'failed',
      failedStage: 'extracting',
      errorCode: 'INVALID_INPUT',
      finishedAt: failed.updatedAt,
      steps: [{ step: '服务端任务', status: 'error' }],
    });
    expect(trace?.record.inputUrl).not.toContain('private');
  });

  it('sends the server video warnings once after sync and keeps failed captures distinct', async () => {
    const video = { ...queued, pool: 'video' as const };
    client.list.mockResolvedValue({ jobs: [video], nextCursor: null });
    await queue.refresh();
    const degradedReasons = ['未获取平台字幕', '原片未上云', '仅获取 1 张视频画面'];
    const done = { ...completed, pool: video.pool, degradedReasons };
    const failure = { ...failed, id: 'empty', pool: video.pool, errorMessage: '无有效素材' };
    client.list.mockResolvedValue({ jobs: [done, failure], nextCursor: null });
    await expect(queue.refresh()).rejects.toThrow('尚未同步');
    expect(changes.some((e) => e.completed)).toBe(false);
    device.commit({ ...saved, kind: 'video_note' });
    await queue.refresh();
    await queue.refresh();
    expect(changes.flatMap((e) => e.completed ?? [])).toEqual([
      { taskId: video.id, docId: saved.id, title: saved.title, degradedReasons },
    ]);
    expect(queue.listTasks()).toMatchObject([{ id: 'empty', error: '采集视频失败，无有效素材' }]);
  });
  it('tracks a free analysis that finishes before the first poll without re-archiving the original media', async () => {
    const video = { ...queued, pool: 'video' as const, analysis: true };
    await queue.trackAnalysis(video);
    expect(queue.listTasks()[0]).toMatchObject({ analysis: true, status: 'queued' });
    device.commit({ ...saved, kind: 'video_note' });
    client.list.mockResolvedValue({
      jobs: [{ ...video, status: 'completed', docId: saved.id, degradedReasons: ['原片未上云'] }],
      nextCursor: null,
    });
    await queue.refresh();
    expect(changes.at(-1)?.completed?.docId).toBe(saved.id);
    expect(changes.at(-1)?.completed?.degradedReasons).toBeUndefined();
    expect(onEmbeddedVideo).not.toHaveBeenCalled();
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
    const article = { ...completed, degradedReasons: ['MEDIA_ARCHIVE_FAILED'] };
    client.list.mockResolvedValue({ jobs: [article], nextCursor: null });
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
    expect(queue.listTasks()[0]?.docId).toBeUndefined();
    expect(onEmbeddedVideo).not.toHaveBeenCalled();
  });

  it.each(['article', 'video'] as const)(
    'keeps the original %s verification and close notice when reusing a restricted task',
    async (pool) => {
      const sourceUrl = pool === 'video' ? 'https://www.bilibili.com/video/BV1xx411c7mD' : url;
      device.commit({ ...saved, sourceUrl, clipRule: 'restricted_stub', wordCount: 0 });
      const waiting = {
        ...base,
        pool,
        url: sourceUrl,
        canonicalUrl: sourceUrl,
        status: 'waiting_human' as const,
        docId: saved.id,
      };
      client.list.mockResolvedValue({ jobs: [waiting], nextCursor: null });
      await queue.refresh();
      expect(queue.listTasks()[0]).toMatchObject({ docId: saved.id, stage: 'waiting_user' });
      const job = {
        ...waiting,
        status: 'capturing' as const,
        lease: { ownerId: 'device:laptop', expiresAt: now },
      };
      verificationFor.mockReturnValue({ expiresAt: now, pageClosed: true, pageError: undefined });
      client.list.mockResolvedValue({ jobs: [job], nextCursor: null });
      client.submit.mockResolvedValue({ code: 'ACCEPTED', job });
      await queue.refresh();
      const active = queue.listTasks()[0];
      expect(active).toMatchObject({ docId: saved.id, verificationPageClosed: true });
      expect(active?.reparseMode).toBeUndefined();
      const input = { docId: saved.id, mode: 'full' as const, targetMode: 'overwrite' as const };
      await expect(queue.enqueueReparse(input)).resolves.toEqual(active);
      expect(client.submit).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ url: sourceUrl, overwriteDocId: saved.id }),
      );
      if (pool === 'article')
        expect((await queue.enqueue({ urls: [url] })).skippedDuplicates).toBe(1);
      expect(queue.listTasks()).toEqual([active]);
      expect(changes).toHaveLength(2);
      expect(client.cancel).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])('targets the same stub on retry after saveAsNew=%s', async (saveAsNew) => {
    await queue.enqueue({ urls: [url], saveAsNew });
    device.commit({ ...saved, clipRule: 'restricted_stub', wordCount: 0, mediaManifest: [] });
    const waiting = {
      ...base,
      status: 'waiting_human' as const,
      gateReason: 'challenge' as const,
      docId: saved.id,
      updatedAt: '2026-12-09T19:27:05Z',
    };
    if (saveAsNew) {
      client.list.mockResolvedValue({ jobs: [waiting], nextCursor: null });
      await queue.refresh();
      expect(queue.listTasks()[0]?.docId).toBe(saved.id);
    }
    client.list.mockResolvedValue({
      jobs: [{ ...failed, docId: saved.id, updatedAt: '2026-12-09T19:28:00Z' }],
      nextCursor: null,
    });
    await queue.refresh();
    expect(queue.listTasks()[0]?.docId).toBe(saved.id);
    client.submit.mockResolvedValueOnce({ code: 'ACCEPTED', job: { ...queued, id: 'retry' } });
    await queue.retryTask('job');
    const input = client.submit.mock.calls[1]?.[1];
    expect(input).toMatchObject({ url, overwriteDocId: saved.id });
    expect(input?.saveAsNew).not.toBe(true);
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
  it.each([
    ['https://xhslink.com/o/6EqXuKxKzON', 'video:xiaohongshu', 'article'],
    ['https://www.rednote.com/explore/abc?type=video', 'video:xiaohongshu', 'article'],
    ['https://www.youtube.com/watch?v=revive123', 'video:youtube', 'video'],
  ] as const)(
    'uses the current desktop for complete recapture of %s',
    async (sourceUrl, clipRule, pool) => {
      device.store.applyRemoteDocument({ ...saved, kind: 'video_note', sourceUrl, clipRule });
      const original = { ...queued, url: sourceUrl, canonicalUrl: sourceUrl, pool };
      client.submit
        .mockResolvedValueOnce({ code: 'ACCEPTED', job: { ...original, overwriteDocId: saved.id } })
        .mockResolvedValueOnce({ code: 'ACCEPTED', job: { ...original, id: 'copy' } });
      const input = { docId: saved.id, mode: 'full' } as const;
      expect(await queue.enqueueReparse({ ...input, targetMode: 'overwrite' })).toMatchObject({
        docId: saved.id,
        reparseMode: 'full',
      });
      await queue.enqueueReparse({ ...input, targetMode: 'copy' });
      const target = { url: sourceUrl, targetRunner: 'desktop', targetDeviceId: 'laptop' };
      expect(client.submit.mock.calls.map(([, request]) => request)).toEqual([
        { ...target, overwriteDocId: saved.id },
        { ...target, saveAsNew: true, folderPath: 'A/B' },
      ]);
      await expect(
        queue.enqueueReparse({ ...input, mode: 'repair_media', targetMode: 'overwrite' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(client.submit).toHaveBeenCalledTimes(2);
    },
  );
  it.each([
    [null, 'video:local'],
    ['https://media.example.org/watch?v=123', 'video:generic'],
    ['https://xhslink.com/o/6EqXuKxKzON', 'video:generic'],
  ])('does not send unsupported video notes to the server (%s)', async (sourceUrl, clipRule) => {
    device.store.applyRemoteDocument({ ...saved, kind: 'video_note', sourceUrl, clipRule });
    await expect(
      queue.enqueueReparse({ docId: saved.id, mode: 'full', targetMode: 'copy' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(client.submit).not.toHaveBeenCalled();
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
    expect(queue.listTasks()).toMatchObject([{ id: 'job', video: true, status: 'queued' }]);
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
