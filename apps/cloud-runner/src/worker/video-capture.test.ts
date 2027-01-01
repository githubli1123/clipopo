import type { LoggerPort } from '@clipopo/core';
import { MAX_CLOUD_BLOB_BYTES, type ClaimedClipJob } from '@clipopo/shared';
import { afterEach, expect, it, vi } from 'vitest';
import type { BrowserTimeline } from '../browser/video-timeline.js';
import type { ServerRunnerClient } from '../client/server-runner-client.js';
import { createRunnerNetworkGuard } from '../security/network-guard.js';
import { executeClaimedJob, type ExecuteClaimedJobDeps } from './job-executor.js';

const url = 'https://example.com/watch';
const file = 'https://cdn.example.com/stream?token=hidden';
const poster = 'https://cdn.example.com/cover.jpg';
const empty = { frames: [], segments: [] };
const now = new Date().toISOString();
const lease = { jobId: 'job', leaseId: 'lease', ownerId: 'cloud:test', expiresAt: now };
const claimed: ClaimedClipJob = {
  job: {
    id: lease.jobId,
    userId: 'alice',
    pool: 'video',
    status: 'leased',
    targetRunner: 'auto',
    url,
    canonicalUrl: url,
    docId: null,
    lease,
    customInstruction: null,
    createdAt: now,
    updatedAt: now,
  },
  lease,
  egress: { mode: 'direct', proxyGroup: null },
  checkpoints: [],
};

function fixture(video?: BrowserTimeline) {
  const logger: LoggerPort = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: () => logger,
  };
  const serverClient = {
    claimNextJob: vi.fn(),
    getSiteSpecs: vi.fn(),
    renewLease: vi.fn(),
    submitSnapshot: vi.fn(),
    uploadBlob: vi.fn<ServerRunnerClient['uploadBlob']>(),
    checkBlobs: vi.fn<ServerRunnerClient['checkBlobs']>(),
    saveVideo: vi.fn<ServerRunnerClient['saveVideo']>(),
    reportGate: vi.fn(),
    failJob: vi
      .fn<ServerRunnerClient['failJob']>()
      .mockResolvedValue({ ...claimed.job, status: 'failed', errorCode: 'INVALID_INPUT' }),
    completeJob: vi.fn().mockResolvedValue({ ...claimed.job, status: 'completed', docId: 'doc' }),
  } satisfies ServerRunnerClient;
  const deps: ExecuteClaimedJobDeps = {
    serverClient,
    capturer: {
      capture: vi.fn().mockResolvedValue({
        kind: 'captured',
        video,
        userAgent: 'test',
        cookies: [],
        finalUrl: url,
        cleanRequest: { metaHints: { title: '测试课程' } },
      }),
    },
    networkGuard: createRunnerNetworkGuard({
      dnsLookup: () => Promise.resolve([{ address: '1.1.1.1' }]),
    }),
    scratchManager: {
      acquire: vi.fn(),
      complete: vi.fn(),
      fail: vi.fn(),
      sweepExpiredFailed: vi.fn(),
      sweepOrphanedActive: vi.fn(),
    },
    proxyConfig: { defaultProxyUrl: undefined, proxyGroups: {} },
    siteSpecs: [],
    captureTimeoutMs: 2000,
    mediaTimeoutMs: 2000,
    leaseRenewIntervalMs: 60000,
    logger,
  };
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  return { fetch, serverClient, run: () => executeClaimedJob(claimed, deps) };
}
afterEach(() => vi.unstubAllGlobals());

it.each([
  [undefined, '播放器'],
  [{ ...empty, poster }, '未提供可归档的原片'],
] as const)(
  'rejects an empty capture before trying to save a poster or checkpoint',
  async (timeline, reason) => {
    const { fetch, serverClient, run } = fixture(timeline);
    expect(await run()).toEqual({
      kind: 'failed',
      stage: 'extracting',
      errorCode: 'INVALID_INPUT',
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(serverClient.uploadBlob).not.toHaveBeenCalled();
    expect(serverClient.saveVideo).not.toHaveBeenCalled();
    expect(serverClient.completeJob).not.toHaveBeenCalled();
    const failure = serverClient.failJob.mock.calls[0]![0];
    expect(failure.failedStage).toBe('extracting');
    expect(failure.errorMessage).toContain(reason);
  },
);

it.each([
  [403, 'HTTP 403'],
  [200, '25 MiB'],
] as const)(
  'preserves the reason a sole video source is unavailable (%s)',
  async (status, reason) => {
    const { fetch, serverClient, run } = fixture({ ...empty, file, poster });
    fetch.mockImplementation(() =>
      Promise.resolve(
        new Response(null, {
          status,
          headers: {
            'content-length': String(MAX_CLOUD_BLOB_BYTES + 1),
            'content-type': 'video/mp4',
          },
        }),
      ),
    );
    expect(await run()).toMatchObject({ kind: 'failed', stage: 'extracting' });
    const failure = serverClient.failJob.mock.calls[0]![0];
    expect(failure.errorMessage).toContain(reason);
    expect(failure.errorMessage).not.toContain('hidden');
    expect(fetch.mock.calls.every(([target]) => target === file)).toBe(true);
    expect(serverClient.saveVideo).not.toHaveBeenCalled();
    expect(serverClient.completeJob).not.toHaveBeenCalled();
  },
);

it('asks for long-video confirmation before evaluating empty materials', async () => {
  const { serverClient, run } = fixture({ ...empty, durationSec: 7201 });
  expect(await run()).toEqual({ kind: 'gated', gateReason: 'long_video' });
  expect(serverClient.saveVideo.mock.calls[0]![1]).toEqual({
    stepName: 'video_duration',
    jobId: 'job',
    durationSec: 7201,
  });
  expect(serverClient.failJob).not.toHaveBeenCalled();
  expect(serverClient.completeJob).not.toHaveBeenCalled();
});

it('preserves the timeline even when the optional file is inaccessible', async () => {
  const segments = [{ startSec: 1, endSec: 2, text: '字幕' }];
  const { fetch, serverClient, run } = fixture({ ...empty, file, segments });
  fetch.mockImplementation(() => Promise.resolve(new Response(null, { status: 403 })));
  expect(await run()).toMatchObject({ kind: 'completed', docId: 'doc' });
  expect(serverClient.saveVideo.mock.calls[0]![1]).toMatchObject({
    stepName: 'video_capture',
    blobHash: null,
    segments,
  });
  expect(serverClient.failJob).not.toHaveBeenCalled();
});

it('accepts a successfully archived file as the only material', async () => {
  const { fetch, serverClient, run } = fixture({ ...empty, file });
  fetch.mockResolvedValue(new Response('video', { headers: { 'content-type': 'video/mp4' } }));
  serverClient.checkBlobs.mockImplementation((_job, _lease, hashes) =>
    Promise.resolve({ existing: [...hashes], missing: [] }),
  );
  expect(await run()).toMatchObject({ kind: 'completed', docId: 'doc' });
  const capture = serverClient.saveVideo.mock.calls[0]![1];
  expect(capture).toMatchObject({ stepName: 'video_capture', segments: [], frames: [] });
  if (capture.stepName !== 'video_capture') throw Error('Expected a video checkpoint');
  expect(capture.blobHash).toMatch(/^[a-f0-9]{64}$/);
  expect(serverClient.failJob).not.toHaveBeenCalled();
});

it('keeps real frame upload failures at the archiving stage', async () => {
  const { serverClient, run } = fixture({
    ...empty,
    frames: [{ startSec: 1, bytes: Buffer.from('frame') }],
  });
  serverClient.uploadBlob.mockRejectedValue(new Error('保存画面失败'));
  expect(await run()).toMatchObject({ kind: 'failed', stage: 'archiving' });
  expect(serverClient.failJob.mock.calls[0]![0]).toMatchObject({
    failedStage: 'archiving',
    errorMessage: '保存画面失败',
  });
  expect(serverClient.saveVideo).not.toHaveBeenCalled();
  expect(serverClient.completeJob).not.toHaveBeenCalled();
});
