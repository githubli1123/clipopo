import { readdirSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import {
  MAX_CLOUD_BLOB_BYTES,
  VideoClipSettingsSchema,
  type ClaimedClipJob,
  type MediaAsset,
} from '@clipopo/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toByteStream } from '../storage/cas-blob-store.js';
import { RunnerClient } from '../sync/runner-client.js';
import { createDevice, user, image, hash } from '../sync/test-device.js';
import { boundedMediaBody } from './clip-session.js';
import { DesktopRunner } from './desktop-runner.js';
import { executeArticle, type ArticleDeps } from './execute-article.js';
import { archiveMediaAssets, type FetchAsset } from './media-archiver.js';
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
it('keeps oversized video and Live Photo motion local and shares the 25 MiB cover', async () => {
  fetchAsset
    .mockResolvedValueOnce({ hash, byteSize: MAX_CLOUD_BLOB_BYTES, mimeType: 'image/png' })
    .mockResolvedValueOnce({ hash, byteSize: MAX_CLOUD_BLOB_BYTES + 1, mimeType: 'video/mp4' });
  const work: MediaAsset[] = [
    { id: 'm1', kind: 'video', sourceUrl: movie, posterUrl: still, status: 'pending' },
    { id: 'm2', kind: 'live_photo', sourceUrl: still, motionUrl: movie, status: 'pending' },
  ];
  const result = await archiveMediaAssets(work, fetchAsset, url, settings(), scope().signal);
  expect(result.manifest).toMatchObject([
    { id: 'm1', status: 'remote_only', posterBlobHash: hash, blobHash: null },
    { id: 'm2', status: 'local', blobHash: hash, motionBlobHash: null },
  ]);
  expect(result.mappings.map((m) => m.id)).toEqual(['m1', 'motion:m2']);
  expect(fetchAsset).toHaveBeenCalledTimes(2);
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
    localStore: device.store,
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
it('enforces the limit on a body without content-length', async () => {
  const iterator = boundedMediaBody(new Response(image), image.length - 1, scope().signal);
  await expect(iterator.next()).rejects.toThrow('过大');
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
  const openVerification = vi.fn();
  const preventSleep = vi.fn(() => vi.fn());
  device.store.setKv('runner_prevent_sleep', 'true');
  const runner = new DesktopRunner({
    ...deps,
    localStore: device.store,
    syncEngine: device.engine,
    logger: device.logger,
    onChange: vi.fn(),
    preventSleep,
    openVerification,
  });
  runner.start();
  return { runner, auto, renew, claimed, openVerification, preventSleep };
}

it('waits only on user action, never renews manual work, and frees the slot after ten minutes', async () => {
  const { runner, auto, renew, claimed, openVerification, preventSleep } = manualFixture();
  try {
    expect(openVerification).not.toHaveBeenCalled();
    await runner.takeover('job');
    expect(fetchImpl.mock.calls[0]?.[0]).toMatch(/\/clip-jobs\/job\/takeover$/);
    expect(openVerification).toHaveBeenCalledExactlyOnceWith(url);
    await expect(runner.takeover('other')).rejects.toThrow('稍后再接管');
    await vi.advanceTimersByTimeAsync(599_999);
    expect(runner.verificationFor(claimed.job)).toBe(claimed.lease.expiresAt);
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
    expect(openVerification).toHaveBeenCalledExactlyOnceWith(url);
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
it('captures the server URL once after verification and reports a repeated gate without reopening', async () => {
  const { runner, claimed, openVerification, preventSleep } = manualFixture();
  try {
    await runner.takeover('job');
    capture.mockRejectedValue(new VerificationRequired('challenge', '验证'));
    fetchImpl
      .mockResolvedValueOnce(response({ job: claimed.job }))
      .mockResolvedValueOnce(response({ job: { ...claimed.job, status: 'waiting_human' } }));
    await runner.resume('job');
    await vi.advanceTimersByTimeAsync(1);
    expect(capture).toHaveBeenCalledExactlyOnceWith(url, expect.anything());
    expect(openVerification).toHaveBeenCalledOnce();
    expect(preventSleep).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls.at(-1)?.[0]).toMatch(/\/gate$/);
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
