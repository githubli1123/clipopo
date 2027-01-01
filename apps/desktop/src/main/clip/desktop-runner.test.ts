import { readdirSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { createAppError, VideoClipSettingsSchema, type ClaimedClipJob } from '@clipopo/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toByteStream } from '../storage/cas-blob-store.js';
import { RunnerClient } from '../sync/runner-client.js';
import { createDevice, user, image, hash } from '../sync/test-device.js';
import { DesktopRunner } from './desktop-runner.js';
import type { CapturedPage } from './electron-capturer.js';
import { executeVideo, type VideoCollector } from './execute-video.js';
import { executeArticle, type ArticleDeps } from './execute-article.js';
import type { FetchAsset } from './media-archiver.js';
import { RunnerFailures } from './runner-failures.js';
import { VerificationRequired } from './verification-required.js';

const url = 'https://example.org/page';
const still = url + '/still';
const movie = url + '/movie';
const session = user('alice');
function claim(): ClaimedClipJob {
  const now = new Date().toISOString();
  const lease = {
    jobId: 'job',
    ownerId: 'device:laptop',
    leaseId: 'lease',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  return {
    job: {
      userId: 'alice',
      id: 'job',
      status: 'leased',
      url,
      canonicalUrl: url,
      lease,
      docId: null,
      customInstruction: null,
      pool: 'article',
      targetRunner: 'auto',
      createdAt: now,
      updatedAt: now,
    },
    lease,
    egress: { mode: 'direct', proxyGroup: null },
    checkpoints: [],
  };
}
function response(value: object) {
  return Response.json({ ok: true, value, traceId: 'test' });
}
const settings = () => VideoClipSettingsSchema.parse({});
let device: ReturnType<typeof createDevice>;
let deps: ArticleDeps;
let client: RunnerClient;
const capture = vi.fn<ArticleDeps['capturer']['capture']>();
const fetchAsset = vi.fn<FetchAsset>();
const fetchImpl = vi.fn<typeof fetch>();
function requestBody(index: number): unknown {
  const body = fetchImpl.mock.calls.at(index)?.[1]?.body;
  if (typeof body !== 'string') throw new Error('expected JSON');
  return JSON.parse(body);
}
const scope = () => ({ session, signal: device.store.workspaceSignal });
beforeEach(() => {
  vi.resetAllMocks();
  device = createDevice();
  client = new RunnerClient(fetchImpl);
  deps = {
    client,
    collectVideo: vi.fn(),
    localStore: device.store,
    cas: device.cas,
    capturer: { capture },
    fetchAsset,
    settings,
    failures: new RunnerFailures(join(device.root, 'failed'), device.logger),
  };
});
afterEach(() => {
  vi.useRealTimers();
  device.store.close();
  rmSync(device.root, { recursive: true, force: true });
});
it('uses only job-authorized blob routes, reports degraded images and preserves server order', async () => {
  const claimed = claim();
  const ingested = await device.cas.ingest({
    kind: 'byte_stream',
    mimeType: 'image/png',
    stream: toByteStream(image),
  });
  if (!ingested.ok) throw Error(ingested.error.message);
  fetchAsset.mockResolvedValueOnce(ingested.value).mockResolvedValueOnce(null);
  capture.mockResolvedValue({ html: '<p>Example</p>', finalUrl: url, screenshotJpeg: image });
  fetchImpl
    .mockResolvedValueOnce(
      response({
        outcome: 'cleaned',
        job: claimed.job,
        mediaWorkList: [
          { id: 'm1', kind: 'image', sourceUrl: still, status: 'pending' },
          { id: 'm2', kind: 'image', sourceUrl: url + '/missing', status: 'pending' },
          { id: 'm3', kind: 'image', sourceUrl: still, status: 'pending' },
        ],
      }),
    )
    .mockResolvedValueOnce(response({ existing: [], missing: [hash] }))
    .mockResolvedValueOnce(response({ hash, byteSize: image.length }))
    .mockResolvedValueOnce(
      response({ job: { ...claimed.job, status: 'completed', docId: 'doc' } }),
    );
  expect(await executeArticle(deps, scope(), claimed)).toEqual({ docId: 'doc', mappings: [] });
  expect(capture.mock.calls[0]?.[0]).toBe(url);
  expect(capture.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  expect(fetchAsset).toHaveBeenCalledTimes(2);
  expect(
    fetchImpl.mock.calls.map(
      ([addr]) => (addr instanceof Request ? addr.url : addr.toString()).split('/job/')[1],
    ),
  ).toEqual(['snapshot', 'blobs/check', 'blobs/' + hash, 'complete']);
  for (const [, init] of fetchImpl.mock.calls.slice(1, 3))
    expect(new Headers(init?.headers).get('x-lease-id')).toBe('lease');
  expect(fetchImpl.mock.calls[0]?.[1]?.body).not.toContain('screenshot');
  expect(requestBody(-1)).toMatchObject({
    leaseId: 'lease',
    mediaUpdates: [
      { mediaId: 'm1', blobHash: hash },
      { mediaId: 'm2', status: 'failed' },
      { mediaId: 'm3', blobHash: hash },
    ],
  });
});

it('resumes from a verified media list and never claims success for an inaccessible asset', async () => {
  const claimed = claim();
  claimed.mediaWorkList = [
    { id: 'm1', kind: 'live_photo', sourceUrl: still, motionUrl: movie, status: 'pending' },
  ];
  fetchAsset.mockResolvedValue(null);
  const complete = vi
    .spyOn(client, 'complete')
    .mockResolvedValue({ ...claimed.job, status: 'completed', docId: 'doc' });
  await executeArticle(deps, scope(), claimed);
  expect(capture).not.toHaveBeenCalled();
  expect(complete.mock.calls[0]?.[2]).toMatchObject([
    { mediaId: 'm1', status: 'failed', archiveState: 'failed' },
  ]);
  expect(fetchImpl).not.toHaveBeenCalled();
});
it('only reports a gate and never submits the restricted HTML', async () => {
  const claimed = claim();
  capture.mockRejectedValue(new VerificationRequired('login_required', '登录后继续'));
  fetchImpl.mockResolvedValue(response({ job: { ...claimed.job, status: 'waiting_human' } }));
  await executeArticle(deps, scope(), claimed);
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(fetchImpl.mock.calls[0]?.[0]).toMatch(/\/gate$/);
  expect(requestBody(0)).toEqual({
    leaseId: 'lease',
    gateReason: 'login_required',
    title: '登录后继续',
  });
});
it('expires failure markers without persisting page data', async () => {
  capture.mockRejectedValue(new Error(url));
  const fail = vi.spyOn(client, 'fail').mockResolvedValue({ job: claim().job });
  await executeArticle(deps, scope(), claim());
  expect(fail.mock.calls[0]?.[2].failedStage).toBe('loading');
  const dir = join(device.root, 'failed');
  const path = join(dir, readdirSync(dir)[0]!);
  expect(readFileSync(path, 'utf8')).not.toContain('example.org');
  utimesSync(path, 0, 0);
  await deps.failures.sweep();
  expect(readdirSync(dir)).toEqual([]);
});
it('heartbeats while busy, bounds concurrency and releases sleep prevention after a workspace change', async () => {
  vi.useFakeTimers();
  vi.spyOn(deps.failures, 'sweep').mockResolvedValue();
  device.store.setKv('runner_prevent_sleep', 'true');
  const beat = vi
    .spyOn(client, 'heartbeat')
    .mockResolvedValue({ ...session.device, runnerEnabled: true });
  const take = vi.spyOn(client, 'claim').mockResolvedValue(claim());
  const renew = vi.spyOn(client, 'renew').mockImplementation(() => Promise.resolve(claim().lease));
  const release = vi.fn();
  const pending = Promise.withResolvers<never>();
  capture.mockReturnValue(pending.promise);
  const runner = new DesktopRunner({
    ...deps,
    syncEngine: device.engine,
    logger: device.logger,
    onChange: vi.fn(),
    openVerification: vi.fn(),
    preventSleep: () => release,
  });
  runner.start();
  try {
    await vi.advanceTimersByTimeAsync(46_000);
    expect(beat).toHaveBeenCalledTimes(3);
    expect(take).toHaveBeenCalledOnce();
    expect(renew).toHaveBeenCalledTimes(2);
    await expect(runner.takeover('other')).rejects.toThrow('稍后再接管');
    device.store.setAuthSession(user('bob'));
    expect(capture.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(release).toHaveBeenCalledOnce();
    pending.reject(Error('canceled'));
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchImpl).not.toHaveBeenCalled();
  } finally {
    runner.dispose();
  }
});
it('rejects a different owner or account before capture', async () => {
  const claimed = claim();
  fetchImpl.mockResolvedValueOnce(
    response({ claimed: { ...claimed, job: { ...claimed.job, userId: 'bob' } } }),
  );
  await expect(client.claim(scope())).rejects.toThrow('不属于本机');
});
function manualFixture() {
  vi.useFakeTimers();
  vi.spyOn(deps.failures, 'sweep').mockResolvedValue();
  vi.spyOn(client, 'heartbeat').mockResolvedValue({ ...session.device, runnerEnabled: true });
  const auto = vi.spyOn(client, 'claim').mockResolvedValue(null);
  const renew = vi.spyOn(client, 'renew');
  const claimed = claim();
  claimed.lease.expiresAt = new Date(Date.now() + 600_000).toISOString();
  claimed.job = { ...claimed.job, status: 'capturing', lease: claimed.lease };
  fetchImpl.mockResolvedValueOnce(response({ claimed }));
  const read = vi
    .fn<() => Promise<CapturedPage>>()
    .mockResolvedValue({ html: '<article>已验证</article>', finalUrl: url });
  const openVerification = vi
    .fn<ConstructorParameters<typeof DesktopRunner>[0]['openVerification']>()
    .mockImplementation(() => () => read());
  const onChange = vi.fn();
  const preventSleep = vi.fn(() => vi.fn());
  device.store.setKv('runner_prevent_sleep', 'true');
  const runner = new DesktopRunner({
    ...deps,
    syncEngine: device.engine,
    logger: device.logger,
    onChange,
    preventSleep,
    openVerification,
  });
  runner.start();
  return { runner, auto, renew, claimed, read, openVerification, preventSleep, onChange };
}

it('prompts on close without uploading and reuses the same deadline on reopen', async () => {
  const { runner, claimed, openVerification, onChange } = manualFixture();
  try {
    await runner.takeover('job');
    onChange.mockClear();
    await openVerification.mock.calls[0]![1]();
    expect(onChange).toHaveBeenCalledOnce();
    expect(runner.verificationFor(claimed.job)).toEqual({
      expiresAt: claimed.lease.expiresAt,
      pageClosed: true,
    });
    await runner.takeover('job');
    expect(openVerification).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(runner.verificationFor(claimed.job)).toEqual({
      expiresAt: claimed.lease.expiresAt,
      pageClosed: false,
    });
    runner.cancel('job');
    onChange.mockClear();
    expect(openVerification.mock.calls[1]![1]()).toBeUndefined();
    expect(onChange).not.toHaveBeenCalled();
    expect(runner.verificationFor(claimed.job)).toBeUndefined();
    expect(capture).not.toHaveBeenCalled();
  } finally {
    runner.dispose();
  }
});

it('waits only on user action, never renews manual work, and frees the slot after ten minutes', async () => {
  const { runner, auto, renew, claimed, openVerification, preventSleep } = manualFixture();
  try {
    expect(openVerification).not.toHaveBeenCalled();
    await runner.takeover('job');
    expect(fetchImpl.mock.calls[0]?.[0]).toMatch(/\/clip-jobs\/job\/takeover$/);
    expect(openVerification).toHaveBeenCalledExactlyOnceWith(url, expect.any(Function));
    await expect(runner.takeover('other')).rejects.toThrow('稍后再接管');
    await vi.advanceTimersByTimeAsync(599_999);
    expect(runner.verificationFor(claimed.job)).toEqual({
      expiresAt: claimed.lease.expiresAt,
      pageClosed: false,
    });
    expect(renew).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
    expect(preventSleep).not.toHaveBeenCalled();
    expect(auto).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3001);
    expect(runner.verificationFor(claimed.job)).toBeUndefined();
    await expect(runner.resume('job')).rejects.toThrow('接管已结束');
    expect(auto).toHaveBeenCalled();
  } finally {
    runner.dispose();
  }
});
it('lets a click during an empty poll take over without a second click', async () => {
  const { runner, auto, openVerification } = manualFixture();
  try {
    const poll = Promise.withResolvers<null>();
    auto.mockReturnValueOnce(poll.promise);
    await vi.advanceTimersByTimeAsync(3001);
    expect(auto).toHaveBeenCalledOnce();
    const request = runner.takeover('job');
    expect(fetchImpl).not.toHaveBeenCalled();
    poll.resolve(null);
    await request;
    expect(openVerification).toHaveBeenCalledExactlyOnceWith(url, expect.any(Function));
  } finally {
    runner.dispose();
  }
});
it('never reopens a pending verification after switching accounts', async () => {
  const { runner, openVerification } = manualFixture();
  try {
    await runner.takeover('job');
    device.store.setAuthSession(user('bob'));
    runner.resetWorkspace();
    await expect(runner.takeover('job')).rejects.toThrow('接管已结束');
    expect(openVerification).toHaveBeenCalledOnce();
    expect(capture).not.toHaveBeenCalled();
  } finally {
    runner.dispose();
  }
});
it('rechecks the live lease before continuing and never captures after a remote cancellation', async () => {
  const { runner, claimed } = manualFixture();
  try {
    await runner.takeover('job');
    fetchImpl.mockResolvedValueOnce(response({ job: { ...claimed.job, status: 'canceled' } }));
    await expect(runner.resume('job')).rejects.toThrow('移交');
    expect(capture).not.toHaveBeenCalled();
  } finally {
    runner.dispose();
  }
});
it.each(['open', 'closed'])(
  'continues the %s verification tab without navigating again',
  async (state) => {
    const { runner, claimed, openVerification, read, preventSleep } = manualFixture();
    try {
      await runner.takeover('job');
      if (state === 'closed') await openVerification.mock.calls[0]![1]();
      expect(read).toHaveBeenCalledTimes(state === 'closed' ? 1 : 0);
      expect(fetchImpl).toHaveBeenCalledOnce();
      fetchImpl
        .mockResolvedValueOnce(response({ job: claimed.job }))
        .mockResolvedValueOnce(
          response({ outcome: 'cleaned', job: claimed.job, mediaWorkList: [] }),
        )
        .mockResolvedValueOnce(
          response({ job: { ...claimed.job, status: 'completed', docId: 'doc' } }),
        );
      await runner.resume('job');
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledOnce();
      expect(capture).not.toHaveBeenCalled();
      expect(openVerification).toHaveBeenCalledOnce();
      expect(preventSleep).toHaveBeenCalledOnce();
      expect(fetchImpl.mock.calls[2]?.[0]).toMatch(/\/snapshot$/);
      expect(requestBody(2)).toMatchObject({
        leaseId: 'lease',
        snapshot: { html: '<article>已验证</article>', url },
      });
      expect(fetchImpl.mock.calls[3]?.[0]).toMatch(/\/complete$/);
    } finally {
      runner.dispose();
    }
  },
);
it('waits for the page read before offering to continue after close', async () => {
  const { runner, claimed, openVerification, read, onChange } = manualFixture();
  const pending = Promise.withResolvers<CapturedPage>();
  try {
    await runner.takeover('job');
    onChange.mockClear();
    read.mockReturnValueOnce(pending.promise);
    const closing = openVerification.mock.calls[0]![1]();
    expect(runner.verificationFor(claimed.job)?.pageClosed).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    pending.reject(createAppError('INVALID_INPUT', '未读到正文'));
    await closing;
    expect(onChange).toHaveBeenCalledOnce();
    expect(runner.verificationFor(claimed.job)).toMatchObject({
      pageClosed: true,
      pageError: '未读到正文',
    });
  } finally {
    runner.dispose();
  }
});
it('keeps the lease on a wrong page, then discards the old read on reopen', async () => {
  const { runner, claimed, openVerification, read } = manualFixture();
  try {
    await runner.takeover('job');
    read.mockRejectedValueOnce(createAppError('INVALID_INPUT', '请重新打开网页'));
    await openVerification.mock.calls[0]![1]();
    expect(runner.verificationFor(claimed.job)?.pageError).toBe('请重新打开网页');
    fetchImpl.mockResolvedValueOnce(response({ job: claimed.job }));
    await expect(runner.resume('job')).rejects.toThrow('请重新打开网页');
    expect(runner.verificationFor(claimed.job)?.pageClosed).toBe(true);
    await runner.takeover('job');
    expect(runner.verificationFor(claimed.job)?.pageError).toBeUndefined();
    expect(read).toHaveBeenCalledOnce();
    await openVerification.mock.calls[1]![1]();
    expect(read).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(capture).not.toHaveBeenCalled();
  } finally {
    runner.dispose();
  }
});
it('keeps the new tab open when an earlier continue is still checking ownership', async () => {
  const { runner, claimed, read } = manualFixture();
  try {
    await runner.takeover('job');
    const check = Promise.withResolvers<Response>();
    fetchImpl.mockReturnValueOnce(check.promise);
    const continuing = runner.resume('job');
    await runner.takeover('job');
    check.resolve(response({ job: claimed.job }));
    await expect(continuing).rejects.toThrow('网页已重新打开');
    expect(read).not.toHaveBeenCalled();
    expect(runner.verificationFor(claimed.job)?.pageClosed).toBe(false);
  } finally {
    runner.dispose();
  }
});
it('does not submit an in-flight read after an account switch', async () => {
  const { runner, claimed, read, openVerification } = manualFixture();
  const pending = Promise.withResolvers<CapturedPage>();
  try {
    await runner.takeover('job');
    read.mockReturnValueOnce(pending.promise);
    const closing = openVerification.mock.calls[0]![1]();
    fetchImpl.mockResolvedValueOnce(response({ job: claimed.job }));
    const resumed = runner.resume('job');
    await vi.advanceTimersByTimeAsync(1);
    device.store.setAuthSession(user('bob'));
    pending.resolve({ html: '<article>previous account</article>', finalUrl: url });
    await closing;
    await expect(resumed).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(capture).not.toHaveBeenCalled();
  } finally {
    runner.dispose();
  }
});
it('rejects an unrelated device list and removal of this session', async () => {
  fetchImpl.mockResolvedValue(response({ devices: [session.device, user('bob').device] }));
  await expect(client.devices(scope())).rejects.toThrow('账号不符');
  await expect(
    client.changeDevice(scope(), { kind: 'remove', deviceId: 'laptop' }),
  ).rejects.toThrow('账号设置');
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it('hands the server-selected post video to the same lease without fetching it as an article', async () => {
  const claimed = claim();
  claimed.job.url = 'https://xhslink.com/o/6EqXuKxKzON';
  const post = {
    id: 'm1',
    kind: 'video',
    provider: 'xiaohongshu',
    role: 'content',
    title: '主视频',
    sourceUrl: 'https://cdn.example.org/main.mp4',
    status: 'remote_only',
    durationSec: 30,
  } as const;
  const job = { ...claimed.job, pool: 'video', status: 'capturing' };
  const collectVideo = vi.fn<VideoCollector>().mockResolvedValue({
    ok: true,
    value: {
      asset: { ...post, id: 'v1' },
      frames: [],
      segments: [{ startSec: 1, endSec: 2, text: '测试' }],
    },
  });
  capture.mockResolvedValue({
    html: '<video></video>',
    finalUrl: 'https://www.rednote.com/discovery/item/123?type=video',
  });
  fetchImpl
    .mockResolvedValueOnce(response({ outcome: 'cleaned', job, mediaWorkList: [post] }))
    .mockResolvedValueOnce(response({ saved: true }))
    .mockResolvedValueOnce(response({ job: { ...job, status: 'completed', docId: 'vdoc' } }));
  expect(await executeArticle({ ...deps, collectVideo }, scope(), claimed)).toEqual({
    docId: 'vdoc',
    mappings: [],
  });
  expect(capture).toHaveBeenCalledOnce();
  expect(collectVideo).toHaveBeenCalledWith('job', claimed.job.url, scope().signal, false, post);
  expect(fetchAsset).not.toHaveBeenCalled();
  expect(requestBody(1)).toMatchObject({
    leaseId: 'lease',
    checkpoint: { url: claimed.job.url, stepName: 'video_capture' },
  });
  expect(requestBody(2)).toEqual({ leaseId: 'lease', mediaUpdates: [] });
});

it('prepares a leased video and checkpoints its timeline before completion, without writing a local note', async () => {
  const scopeJob = claim();
  scopeJob.job.pool = 'video';
  scopeJob.job.url = 'https://youtu.be/abc';
  const collectVideo = vi.fn<VideoCollector>().mockResolvedValue({
    ok: true,
    value: {
      asset: {
        id: 'v1',
        title: '课程',
        sourceUrl: scopeJob.job.url,
        kind: 'video',
        status: 'remote_only',
      },
      frames: [],
      segments: [{ startSec: 0, endSec: 3, text: '测试' }],
    },
  });
  fetchImpl
    .mockResolvedValueOnce(response({ saved: true }))
    .mockResolvedValueOnce(
      response({ job: { ...scopeJob.job, status: 'completed', docId: 'vdoc' } }),
    );
  const result = await executeVideo(
    { ...deps, collectVideo, localStore: device.store },
    scope(),
    scopeJob,
  );
  expect(result).toEqual({ docId: 'vdoc', mappings: [] });
  expect(requestBody(0)).toMatchObject({
    leaseId: 'lease',
    checkpoint: { stepName: 'video_capture', jobId: 'job', segments: [{ text: '测试' }] },
  });
  expect(requestBody(1)).toEqual({ leaseId: 'lease', mediaUpdates: [] });
  expect(device.store.getDocument('vdoc')).toBeNull();
});

it('pauses long clips before submission and reuses a capture made on another device', async () => {
  const scopeJob = claim();
  scopeJob.job.pool = 'video';
  scopeJob.job.url = 'https://youtu.be/abc';
  const collectVideo = vi
    .fn<VideoCollector>()
    .mockResolvedValue({ ok: true, value: { durationSec: 7380 } });
  fetchImpl.mockResolvedValueOnce(response({ saved: true }));
  await executeVideo({ ...deps, collectVideo, localStore: device.store }, scope(), scopeJob);
  expect(requestBody(0)).toMatchObject({
    leaseId: 'lease',
    checkpoint: { stepName: 'video_duration', durationSec: 7380 },
  });
  expect(fetchImpl).toHaveBeenCalledOnce();
  scopeJob.checkpoints.push({
    jobId: 'job',
    stepName: 'video_capture',
    title: '测试',
    url: scopeJob.job.url,
    blobHash: hash,
    posterBlobHash: null,
    segments: [],
    frames: [],
  });
  fetchImpl.mockResolvedValueOnce(
    response({ job: { ...scopeJob.job, status: 'completed', docId: 'vdoc' } }),
  );
  expect(
    await executeVideo({ ...deps, collectVideo, localStore: device.store }, scope(), scopeJob),
  ).toMatchObject({
    docId: 'vdoc',
  });
  expect(collectVideo).toHaveBeenCalledOnce();
});
