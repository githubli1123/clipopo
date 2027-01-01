import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type {
  ClaimedClipJob,
  CleanRequest,
  ClipJobDto,
  ClipJobGateReason,
  DocumentMediaItemPatch,
  MediaAsset,
} from '@clipopo/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createChromiumPool, type ChromiumPool } from './browser/chromium-pool.js';
import * as timelines from './browser/video-timeline.js';
import { createPlaywrightArticleCapturer } from './browser/playwright-capturer.js';
import type { ServerRunnerClient } from './client/server-runner-client.js';
import { createRunnerNetworkGuard } from './security/network-guard.js';
import { executeClaimedJob } from './worker/job-executor.js';
import { createScratchManager } from './workspace/scratch-manager.js';

// Generated VP8, 64x48 at 5 fps. Black for 1s, left white bar for 2s, right white bar for 1s.
const TEST_VIDEO =
  'data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAQjEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEMTbuMU6uEHFO7a1OsggPV7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECvQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAvrwgDgibCBQLqBMJqBAhJUw2fRc3POY8CLY8WIAAAAAAAAAAFnyJhFo4dFTkNPREVSRIeLTGF2YyBsaWJ2cHhnyKJFo4hEVVJBVElPTkSHlDAwOjAwOjA0LjAwMDAwMDAwMAAAH0O2dUJt54EAo6iBAACAsAIAnQEqQAAwAABHCIWFiIWEiAICAAaOT8zHm/FYAP7/q1CAo5aBAMgA0QEAARAQABgAGFgv9AAIjAAAo5aBAZAA0QEAARAQABgAGFgv9AAIjAAAo5aBAlgA0QEAARAQABgAGFgv9AAIjAAAo5aBAyAA0QEAARAQABgAGFgv9AAIjAAAo76BA+iAcAQAnQEqQAAwAABHCIWFiIWEiAICAFOAipq31m2IXToVe/e4kxvp2VIkIcgA/v9AX//+WgB+/51sAKOWgQSwANEBAAEQEAAYABhYL/QACIwAAKOWgQV4ANEBAAEQEAAYABhYL/QACIwAAKOWgQZAANEBAAEQEAAYABhYL/QACIwAAKOWgQcIANEBAAEQEAAYABhYL/QACIwAAKO+gQfQgHAEAJ0BKkAAMAAARwiFhYiFhIgCAgBTgIqat9ZtiF06FXv3uJMb6dlSJCHIAP7/QF///loAfv+dbACjloEImADRAQABEBAAGAAYWC/0AAiMAACjloEJYADRAQABEBAAGAAYWC/0AAiMAACjloEKKADRAQABEBAAGAAYWC/0AAiMAACjloEK8ADRAQABEBAAGAAYWC/0AAiMAACjvoELuIAwBACdASpAADAAAEcIhYWIhYSIAgIAB5DyVXdHzwHK3f3XfT6PtZGXwbgA/v+rUvf//wbAS3//w/gAo5aBDIAA0QEAARAQABgAGFgv9AAIjAAAo5aBDUgA0QEAARAQABgAGFgv9AAIjAAAo5aBDhAA0QEAARAQABgAGFgv9AAIjAAAo5aBDtgA0QEAARAQABgAGFgv9AAIjAAAHFO7a8m7j7OBALeK94EB8YIBYvCBA7uQs4ID6LeK94EB8YIBYvCBjbuRs4IH0LeL94EB8YIBYvCCAS27kbOCC7i3i/eBAfGCAWLwggHN';
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK4cAAAAASUVORK5CYII=',
  'base64',
);
const TINY_PNG_HASH = createHash('sha256').update(TINY_PNG).digest('hex');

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

function createStubClient(overrides: Partial<ServerRunnerClient>): ServerRunnerClient {
  return {
    claimNextJob: vi.fn<ServerRunnerClient['claimNextJob']>(),
    renewLease: vi.fn<ServerRunnerClient['renewLease']>((jobId, leaseId) =>
      Promise.resolve({
        jobId,
        leaseId,
        ownerId: 'cloud:test',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    ),
    getSiteSpecs: vi.fn<ServerRunnerClient['getSiteSpecs']>(),
    submitSnapshot: vi.fn<ServerRunnerClient['submitSnapshot']>(),
    checkBlobs: vi.fn<ServerRunnerClient['checkBlobs']>(),
    uploadBlob: vi.fn<ServerRunnerClient['uploadBlob']>(),
    saveVideo: vi.fn<ServerRunnerClient['saveVideo']>(),
    completeJob: vi.fn<ServerRunnerClient['completeJob']>(),
    reportGate: vi.fn<ServerRunnerClient['reportGate']>(),
    failJob: vi.fn<ServerRunnerClient['failJob']>(),
    ...overrides,
  };
}

let fixtureServer: Server;
let fixtureBaseUrl = '';
let pool: ChromiumPool;
let publicArticleRequests = 0;
const tempDirs: string[] = [];

beforeAll(async () => {
  fixtureServer = createServer((req, res) => {
    const reqUrl = req.url ?? '/';
    if (reqUrl === '/video/post.webm') {
      res.writeHead(200, { 'content-type': 'video/webm' });
      res.end(Buffer.from(TEST_VIDEO.split(',')[1]!, 'base64'));
      return;
    }
    if (reqUrl === '/video/timeline') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><html><head><title>公开课</title></head><body><article><h1>公开课</h1><p>这是一个供测试用的播放器，包含浏览器的时间轴轨道和公开字幕，验证云端采集字幕后能在另一端继续，不再打开原网页。</p><video controls></video></article><script>const track=document.querySelector("video").addTextTrack("subtitles","中文","zh");track.mode="hidden";track.addCue(new VTTCue(11,15,"测试字幕"));</script></body></html>',
      );
      return;
    }
    if (reqUrl === '/articles/public-rich') {
      publicArticleRequests += 1;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html lang="zh-CN">
          <head><title>Cloud Runner Public Article</title></head>
          <body>
            <article>
              <h1>Cloud Runner Public Article</h1>
              <p>This is a public article captured by headless Playwright Chromium without any desktop client running. It verifies lazy image loading, poster extraction, and clean DOM snapshot submission.</p>
              <img loading="lazy" src="${fixtureBaseUrl}/img/hero.png" alt="Hero diagram" />
              <video controls poster="${fixtureBaseUrl}/img/poster.png" src="${fixtureBaseUrl}/video/demo.mp4"></video>
            </article>
          </body>
        </html>`);
      return;
    }

    if (reqUrl === '/articles/challenge-page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <head><title>Just a moment...</title></head>
          <body>
            <div id="challenge-form">Checking your browser before accessing the site.</div>
          </body>
        </html>`);
      return;
    }

    if (reqUrl === '/articles/login-wall') {
      res.writeHead(302, { location: '/login?redirect=%2Farticles%2Flogin-wall' });
      res.end();
      return;
    }

    if (reqUrl.startsWith('/login')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <head><title>Sign in — Protected Journal</title></head>
          <body><main><h1>Sign in</h1><form><input name="email" /></form></main></body>
        </html>`);
      return;
    }

    if (reqUrl === '/img/hero.png' || reqUrl === '/img/poster.png') {
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': String(TINY_PNG.length),
      });
      res.end(TINY_PNG);
      return;
    }

    if (reqUrl === '/img/forbidden.png') {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  });

  await new Promise<void>((resolve) => {
    fixtureServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = fixtureServer.address() as AddressInfo;
  fixtureBaseUrl = `http://127.0.0.1:${String(addr.port)}`;

  pool = createChromiumPool({
    maxJobsPerBrowser: 20,
    logger: createNoopLogger(),
  });
});

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await pool.close();
  await new Promise<void>((resolve) => fixtureServer.close(() => resolve()));
});

function makeClaimedJob(params: {
  readonly id: string;
  readonly url: string;
  readonly leaseId: string;
  readonly checkpoints?: ClaimedClipJob['checkpoints'];
  readonly mediaWorkList?: MediaAsset[];
}): ClaimedClipJob {
  const nowIso = new Date().toISOString();
  const job: ClipJobDto = {
    id: params.id,
    userId: 'user-1',
    url: params.url,
    canonicalUrl: params.url,
    customInstruction: null,
    targetRunner: 'auto',
    pool: 'article',
    docId: null,
    status: 'leased',
    lease: {
      ownerId: 'cloud:test',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  return {
    job,
    lease: {
      jobId: params.id,
      leaseId: params.leaseId,
      ownerId: 'cloud:test',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
    egress: { mode: 'direct', proxyGroup: null },
    checkpoints: params.checkpoints ?? [],
    ...(params.mediaWorkList ? { mediaWorkList: params.mediaWorkList } : {}),
  };
}

describe('CloudRunner Playwright end-to-end execution', () => {
  it('reads decoded video under an overlay and omits blank and duplicate frames', async () => {
    await pool.withContext({}, async (context) => {
      const page = await context.newPage();
      await page.setContent(
        '<video controls src="' +
          TEST_VIDEO +
          '"></video><div style="position:fixed;inset:0;background:black"></div>',
      );
      const timeline = await timelines.readVideoTimeline(page, false);
      expect(timeline.durationSec).toBe(4);
      expect(timeline.frames.map((frame) => frame.startSec)).toEqual([1, 3]);
      expect(timeline.frames[0]!.bytes.equals(timeline.frames[1]!.bytes)).toBe(false);
      for (const { bytes } of timeline.frames)
        expect(bytes.subarray(0, 3).toString('hex')).toBe('ffd8ff');
      expect(
        await page.locator('video').evaluate((v: HTMLVideoElement) => v.paused && v.muted),
      ).toBe(true);
    });
  }, 20000);

  it('leaves long videos and encrypted players alone and rejects stale decoder times', async () => {
    await pool.withContext({}, async (context) => {
      const page = await context.newPage();
      await page.setContent('<video></video>');
      const player = page.locator('video');
      await player.evaluate((v: HTMLVideoElement) => {
        Object.defineProperties(v, {
          readyState: { value: 4 },
          duration: { value: 7201 },
          currentSrc: { value: 'https://example.com/test.webm' },
        });
        const track = v.addTextTrack('captions', 'English', 'en');
        track.mode = 'disabled';
        track.addCue(new VTTCue(0, 2, 'Example'));
      });
      expect(await timelines.readVideoTimeline(page, false)).toMatchObject({
        durationSec: 7201,
        frames: [],
        segments: [],
      });
      expect(await player.evaluate((v: HTMLVideoElement) => v.textTracks[0]!.mode)).toBe(
        'disabled',
      );
      await player.evaluate((v: HTMLVideoElement) => {
        Object.defineProperty(v, 'mediaKeys', { value: {} });
      });
      const protectedMedia = await timelines.readVideoTimeline(page, true);
      expect(protectedMedia.file).toBeUndefined();
      expect(protectedMedia.frames).toEqual([]);
      expect(await player.evaluate((v: HTMLVideoElement) => v.muted)).toBe(false);
      await page.setContent('<video src="' + TEST_VIDEO + '"></video>');
      await player.evaluate((v: HTMLVideoElement) => {
        const register = v.requestVideoFrameCallback.bind(v);
        v.requestVideoFrameCallback = (cb) =>
          register((now, meta) => cb(now, { ...meta, mediaTime: 42 }));
      });
      const stale = await timelines.readVideoTimeline(page, false, 800);
      expect(stale.frames).toEqual([]);
    });
  }, 10000);

  it('reads the public player subtitle track and resumes verified video captures without a page or an article snapshot', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'clipopo-runner-video-'));
    tempDirs.push(rootDir);
    const networkGuard = createRunnerNetworkGuard({ allowLoopbackForTest: true });
    const logger = createNoopLogger();
    const proxyConfig = { defaultProxyUrl: undefined, proxyGroups: {} };
    const capturer = createPlaywrightArticleCapturer({ pool, networkGuard, logger, proxyConfig });
    const start = vi.spyOn(capturer, 'capture');
    const claimed = makeClaimedJob({
      id: 'job-video',
      url: fixtureBaseUrl + '/video/timeline',
      leaseId: 'lease-video',
    });
    claimed.job.pool = 'video';
    const saveVideo = vi.fn<ServerRunnerClient['saveVideo']>();
    const submitSnapshot = vi.fn<ServerRunnerClient['submitSnapshot']>();
    const serverClient = createStubClient({
      submitSnapshot,
      saveVideo,
      completeJob: () => Promise.resolve({ ...claimed.job, status: 'completed', docId: 'vid' }),
    });
    const deps = {
      capturer,
      serverClient,
      networkGuard,
      proxyConfig,
      scratchManager: createScratchManager({ rootDir, failedTtlMs: 60000 }),
      siteSpecs: [],
      captureTimeoutMs: 15000,
      mediaTimeoutMs: 10000,
      leaseRenewIntervalMs: 30000,
      logger,
    };
    expect(await executeClaimedJob(claimed, deps)).toMatchObject({
      kind: 'completed',
      reusedSnapshot: false,
    });
    const checkpoint = saveVideo.mock.calls[0]![1];
    expect(checkpoint).toMatchObject({
      stepName: 'video_capture',
      title: '公开课',
      segments: [{ startSec: 11, endSec: 15, text: '测试字幕' }],
    });
    expect(await executeClaimedJob({ ...claimed, checkpoints: [checkpoint] }, deps)).toMatchObject({
      kind: 'completed',
      reusedSnapshot: true,
    });
    expect(start).toHaveBeenCalledOnce();
    expect(submitSnapshot).not.toHaveBeenCalled();
  }, 20000);

  it('captures a public rich article, uploads verified <=25MiB blobs, completes job, and deletes scratch immediately', async () => {
    const scratchRoot = await mkdtemp(join(tmpdir(), 'clipopo-runner-e2e-'));
    tempDirs.push(scratchRoot);
    const scratchManager = createScratchManager({ rootDir: scratchRoot, failedTtlMs: 60_000 });
    const networkGuard = createRunnerNetworkGuard({ allowLoopbackForTest: true });
    const capturer = createPlaywrightArticleCapturer({
      pool,
      networkGuard,
      proxyConfig: { defaultProxyUrl: undefined, proxyGroups: {} },
      logger: createNoopLogger(),
    });

    const uploadedBlobs = new Map<string, Uint8Array>();
    let submittedSnapshot: CleanRequest | null = null;
    let completedUpdates: readonly DocumentMediaItemPatch[] = [];

    const mediaWorkList: MediaAsset[] = [
      {
        id: 'm1',
        kind: 'image',
        sourceUrl: `${fixtureBaseUrl}/img/hero.png`,
        blobHash: null,
        status: 'pending',
      },
      {
        id: 'm2',
        kind: 'video',
        role: 'content',
        sourceUrl: `${fixtureBaseUrl}/video/demo.mp4`,
        posterUrl: `${fixtureBaseUrl}/img/poster.png`,
        blobHash: null,
        status: 'remote_only',
        archiveState: 'metadata_only',
      },
      {
        id: 'm3',
        kind: 'live_photo',
        sourceUrl: `${fixtureBaseUrl}/img/hero.png`,
        status: 'pending',
      },
      {
        id: 'm4',
        kind: 'live_photo',
        sourceUrl: `${fixtureBaseUrl}/img/hero.png`,
        motionUrl: `${fixtureBaseUrl}/video/missing.mp4`,
        status: 'pending',
      },
    ];

    const serverClient = createStubClient({
      submitSnapshot: vi.fn<ServerRunnerClient['submitSnapshot']>((_jobId, _leaseId, snapshot) => {
        submittedSnapshot = snapshot;
        return Promise.resolve({
          outcome: 'cleaned',
          job: makeClaimedJob({
            id: 'job-public',
            url: `${fixtureBaseUrl}/articles/public-rich`,
            leaseId: 'lease-pub-1',
          }).job,
          mediaWorkList,
        });
      }),
      checkBlobs: vi.fn<ServerRunnerClient['checkBlobs']>((_jobId, _leaseId, hashes) =>
        Promise.resolve({
          existing: hashes.filter((h) => uploadedBlobs.has(h)),
          missing: hashes.filter((h) => !uploadedBlobs.has(h)),
        }),
      ),
      uploadBlob: vi.fn<ServerRunnerClient['uploadBlob']>((p) => {
        uploadedBlobs.set(p.hash, p.bytes);
        return Promise.resolve({
          hash: p.hash,
          byteSize: p.bytes.byteLength,
          mimeType: p.mimeType,
          existed: false,
        });
      }),
      completeJob: vi.fn<ServerRunnerClient['completeJob']>((jobId, _leaseId, mediaUpdates) => {
        completedUpdates = mediaUpdates;
        const nowIso = new Date().toISOString();
        return Promise.resolve({
          id: jobId,
          userId: 'user-1',
          url: `${fixtureBaseUrl}/articles/public-rich`,
          canonicalUrl: `${fixtureBaseUrl}/articles/public-rich`,
          customInstruction: null,
          targetRunner: 'auto',
          pool: 'article',
          status: 'completed',
          docId: 'doc-public-1',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }),
    });

    const claimed = makeClaimedJob({
      id: 'job-public',
      url: `${fixtureBaseUrl}/articles/public-rich`,
      leaseId: 'lease-pub-1',
    });

    const outcome = await executeClaimedJob(claimed, {
      capturer,
      serverClient,
      networkGuard,
      proxyConfig: { defaultProxyUrl: undefined, proxyGroups: {} },
      scratchManager,
      siteSpecs: [],
      captureTimeoutMs: 15_000,
      mediaTimeoutMs: 10_000,
      leaseRenewIntervalMs: 30_000,
      logger: createNoopLogger(),
    });

    expect(outcome).toEqual({
      kind: 'completed',
      docId: 'doc-public-1',
      reusedSnapshot: false,
    });
    expect(submittedSnapshot).not.toBeNull();
    expect(submittedSnapshot!.html).toContain('Cloud Runner Public Article');
    expect(submittedSnapshot!.metaHints?.title).toBe('Cloud Runner Public Article');
    expect(uploadedBlobs.has(TINY_PNG_HASH)).toBe(true);
    expect(completedUpdates).toEqual([
      { mediaId: 'm1', blobHash: TINY_PNG_HASH, status: 'local' },
      {
        mediaId: 'm2',
        posterBlobHash: TINY_PNG_HASH,
        status: 'remote_only',
        archiveState: 'metadata_only',
      },
      ...['m3', 'm4'].map((mediaId) => ({
        mediaId,
        blobHash: TINY_PNG_HASH,
        posterBlobHash: TINY_PNG_HASH,
        motionBlobHash: null,
        status: 'local',
        archiveState: 'failed',
      })),
    ]);
    expect(existsSync(join(scratchRoot, 'active'))).toBe(true);
    expect(await readdir(join(scratchRoot, 'active'))).toEqual([]);
  }, 30_000);

  it('reports waiting_human gate preserving title and finalUrl on challenge and login walls', async () => {
    const scratchRoot = await mkdtemp(join(tmpdir(), 'clipopo-runner-gate-'));
    tempDirs.push(scratchRoot);
    const scratchManager = createScratchManager({ rootDir: scratchRoot, failedTtlMs: 60_000 });
    const networkGuard = createRunnerNetworkGuard({ allowLoopbackForTest: true });
    const capturer = createPlaywrightArticleCapturer({
      pool,
      networkGuard,
      proxyConfig: { defaultProxyUrl: undefined, proxyGroups: {} },
      logger: createNoopLogger(),
    });

    const gateCalls: Array<{
      readonly gateReason: ClipJobGateReason;
      readonly title?: string;
      readonly finalUrl?: string;
    }> = [];

    const submitSnapshotSpy = vi.fn<ServerRunnerClient['submitSnapshot']>();
    const client = createStubClient({
      submitSnapshot: submitSnapshotSpy,
      reportGate: vi.fn<ServerRunnerClient['reportGate']>((p) => {
        gateCalls.push({
          gateReason: p.gateReason,
          title: p.title,
          finalUrl: p.finalUrl,
        });
        const nowIso = new Date().toISOString();
        return Promise.resolve({
          id: p.jobId,
          userId: 'user-1',
          url: `${fixtureBaseUrl}/articles/login-wall`,
          canonicalUrl: `${fixtureBaseUrl}/articles/login-wall`,
          customInstruction: null,
          targetRunner: 'auto',
          pool: 'article',
          status: 'waiting_human',
          gateReason: p.gateReason,
          docId: 'stub-doc-1',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }),
    });

    const challengeOutcome = await executeClaimedJob(
      makeClaimedJob({
        id: 'job-challenge',
        url: `${fixtureBaseUrl}/articles/challenge-page`,
        leaseId: 'lease-ch-1',
      }),
      {
        capturer,
        serverClient: client,
        networkGuard,
        proxyConfig: { defaultProxyUrl: undefined, proxyGroups: {} },
        scratchManager,
        siteSpecs: [],
        captureTimeoutMs: 15_000,
        mediaTimeoutMs: 10_000,
        leaseRenewIntervalMs: 30_000,
        logger: createNoopLogger(),
      },
    );
    expect(challengeOutcome).toEqual({ kind: 'gated', gateReason: 'challenge' });

    const loginOutcome = await executeClaimedJob(
      makeClaimedJob({
        id: 'job-login',
        url: `${fixtureBaseUrl}/articles/login-wall`,
        leaseId: 'lease-lg-1',
      }),
      {
        capturer,
        serverClient: client,
        networkGuard,
        proxyConfig: { defaultProxyUrl: undefined, proxyGroups: {} },
        scratchManager,
        siteSpecs: [],
        captureTimeoutMs: 15_000,
        mediaTimeoutMs: 10_000,
        leaseRenewIntervalMs: 30_000,
        logger: createNoopLogger(),
      },
    );
    expect(loginOutcome).toEqual({ kind: 'gated', gateReason: 'login_required' });
    expect(gateCalls[0]?.gateReason).toBe('challenge');
    expect(gateCalls[0]?.finalUrl).toBe(`${fixtureBaseUrl}/articles/challenge-page`);
    expect(gateCalls[1]).toEqual({
      gateReason: 'login_required',
      title: 'Sign in — Protected Journal',
      finalUrl: `${fixtureBaseUrl}/login?redirect=%2Farticles%2Flogin-wall`,
    });
    expect(submitSnapshotSpy).not.toHaveBeenCalled();
  }, 30_000);

  it('resumes an interrupted job from verified media_manifest checkpoint without reopening the page', async () => {
    const scratchRoot = await mkdtemp(join(tmpdir(), 'clipopo-runner-relay-'));
    tempDirs.push(scratchRoot);
    const scratchManager = createScratchManager({ rootDir: scratchRoot, failedTtlMs: 60_000 });
    const networkGuard = createRunnerNetworkGuard({ allowLoopbackForTest: true });
    const capturer = createPlaywrightArticleCapturer({
      pool,
      networkGuard,
      proxyConfig: { defaultProxyUrl: undefined, proxyGroups: {} },
      logger: createNoopLogger(),
    });
    const captureSpy = vi.spyOn(capturer, 'capture');
    const requestsBefore = publicArticleRequests;

    const mediaWorkList: MediaAsset[] = [
      {
        id: 'm1',
        kind: 'image',
        sourceUrl: `${fixtureBaseUrl}/img/hero.png`,
        blobHash: null,
        status: 'pending',
      },
      {
        id: 'm2',
        kind: 'image',
        sourceUrl: `${fixtureBaseUrl}/img/forbidden.png`,
        blobHash: null,
        status: 'pending',
      },
    ];

    let completedUpdates: readonly DocumentMediaItemPatch[] = [];
    const submitSnapshotSpy = vi.fn<ServerRunnerClient['submitSnapshot']>();
    const serverClient = createStubClient({
      submitSnapshot: submitSnapshotSpy,
      checkBlobs: vi.fn<ServerRunnerClient['checkBlobs']>((_jobId, _leaseId, hashes) =>
        Promise.resolve({ existing: [], missing: [...hashes] }),
      ),
      uploadBlob: vi.fn<ServerRunnerClient['uploadBlob']>((p) =>
        Promise.resolve({
          hash: p.hash,
          byteSize: p.bytes.byteLength,
          mimeType: p.mimeType,
          existed: false,
        }),
      ),
      completeJob: vi.fn<ServerRunnerClient['completeJob']>((jobId, _leaseId, mediaUpdates) => {
        completedUpdates = mediaUpdates;
        const nowIso = new Date().toISOString();
        return Promise.resolve({
          id: jobId,
          userId: 'user-1',
          url: `${fixtureBaseUrl}/articles/public-rich`,
          canonicalUrl: `${fixtureBaseUrl}/articles/public-rich`,
          customInstruction: null,
          targetRunner: 'auto',
          pool: 'article',
          status: 'completed',
          docId: 'doc-relay-1',
          degradedReasons: ['MEDIA_ARCHIVE_FAILED'],
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }),
    });

    const claimed = makeClaimedJob({
      id: 'job-relay',
      url: `${fixtureBaseUrl}/articles/public-rich`,
      leaseId: 'lease-relay-2',
      checkpoints: [
        { jobId: 'job-relay', stepName: 'html_snapshot', htmlSnapshotKey: 'job-snapshots/u1/j/s' },
        { jobId: 'job-relay', stepName: 'media_manifest', mediaManifest: mediaWorkList },
      ],
      mediaWorkList,
    });

    const outcome = await executeClaimedJob(claimed, {
      capturer,
      serverClient,
      networkGuard,
      proxyConfig: { defaultProxyUrl: undefined, proxyGroups: {} },
      scratchManager,
      siteSpecs: [],
      captureTimeoutMs: 15_000,
      mediaTimeoutMs: 10_000,
      leaseRenewIntervalMs: 30_000,
      logger: createNoopLogger(),
    });

    expect(outcome).toEqual({
      kind: 'completed',
      docId: 'doc-relay-1',
      reusedSnapshot: true,
    });
    expect(captureSpy).not.toHaveBeenCalled();
    expect(publicArticleRequests).toBe(requestsBefore);
    expect(submitSnapshotSpy).not.toHaveBeenCalled();
    expect(completedUpdates).toEqual([
      { mediaId: 'm1', blobHash: TINY_PNG_HASH, status: 'local' },
      { mediaId: 'm2', status: 'failed' },
    ]);
  });

  it('rejects private/loopback/Docker SSRF URLs at loading stage with default production guard', async () => {
    const scratchRoot = await mkdtemp(join(tmpdir(), 'clipopo-runner-ssrf-'));
    tempDirs.push(scratchRoot);
    const scratchManager = createScratchManager({ rootDir: scratchRoot, failedTtlMs: 60_000 });
    const strictGuard = createRunnerNetworkGuard();
    const capturer = createPlaywrightArticleCapturer({
      pool,
      networkGuard: strictGuard,
      proxyConfig: { defaultProxyUrl: undefined, proxyGroups: {} },
      logger: createNoopLogger(),
    });

    const failCalls: Array<{ readonly errorCode: string; readonly failedStage?: string }> = [];
    const serverClient = createStubClient({
      failJob: vi.fn<ServerRunnerClient['failJob']>((p) => {
        failCalls.push({ errorCode: p.errorCode, failedStage: p.failedStage });
        const nowIso = new Date().toISOString();
        return Promise.resolve({
          id: p.jobId,
          userId: 'user-1',
          url: 'http://169.254.169.254/latest/meta-data/',
          canonicalUrl: 'http://169.254.169.254/latest/meta-data/',
          customInstruction: null,
          targetRunner: 'cloud',
          pool: 'article',
          status: 'failed',
          errorCode: p.errorCode,
          failedStage: p.failedStage,
          docId: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }),
    });

    const outcome = await executeClaimedJob(
      makeClaimedJob({
        id: 'job-ssrf',
        url: 'http://169.254.169.254/latest/meta-data/',
        leaseId: 'lease-ssrf-1',
      }),
      {
        capturer,
        serverClient,
        networkGuard: strictGuard,
        proxyConfig: { defaultProxyUrl: undefined, proxyGroups: {} },
        scratchManager,
        siteSpecs: [],
        captureTimeoutMs: 15_000,
        mediaTimeoutMs: 10_000,
        leaseRenewIntervalMs: 30_000,
        logger: createNoopLogger(),
      },
    );

    expect(outcome).toEqual({ kind: 'failed', stage: 'loading', errorCode: 'INVALID_INPUT' });
    expect(failCalls).toEqual([{ errorCode: 'INVALID_INPUT', failedStage: 'loading' }]);
    expect((await readdir(join(scratchRoot, 'failed'))).length).toBe(1);
  });
});

describe('mixed-platform video posts', () => {
  const short = 'https://xhslink.com/o/abc';
  const landing = 'https://www.rednote.com/explore/123abc?type=video';

  async function postFixture(kind: 'video' | 'gallery' | 'article', duration = 32, clock = '') {
    const rootDir = await mkdtemp(join(tmpdir(), 'clipopo-runner-post-'));
    tempDirs.push(rootDir);
    const logger = createNoopLogger();
    const networkGuard = createRunnerNetworkGuard({
      allowLoopbackForTest: true,
      dnsLookup: () => Promise.resolve([{ address: '1.1.1.1' }]),
    });
    const proxyConfig = { defaultProxyUrl: undefined, proxyGroups: {} };
    const urls: string[] = [];
    const asset: MediaAsset = {
      id: 'main',
      kind: 'video',
      role: 'content',
      status: 'remote_only',
      sourceUrl: fixtureBaseUrl + '/video/post.webm',
      posterUrl: fixtureBaseUrl + '/img/poster.png',
      provider: 'xiaohongshu',
    };
    const stream = { h264: [{ masterUrl: asset.sourceUrl }] };
    const gallery = kind === 'gallery';
    const state = {
      type: gallery ? 'normal' : 'video',
      title: '示例笔记',
      imageList: [{ urlDefault: asset.posterUrl, livePhoto: gallery, stream }],
      video: { media: { stream } },
    };
    const html = `<!doctype html><title>示例笔记</title>
    <meta property="og:videotime" content="${clock}">
    <article id="noteContainer"><h1 id="detail-title">示例笔记</h1>
      <p>来自本地测试站点的独立视频或图文笔记，只有服务端清洗后明确允许，才读取原页时间轴。</p>
      <video controls></video></article>
    <script>
      window.__INITIAL_STATE__={note:{noteDetailMap:{'123abc':{note:${JSON.stringify(state)}}}}};
      const video=document.querySelector('video');
      Object.defineProperties(video,{readyState:{value:4},duration:{value:${String(duration)}}});
      const track=video.addTextTrack('subtitles','中文','zh');
      track.mode='hidden';
      track.addCue(new VTTCue(1,4,'原页面的字幕'));
    </script>`;
    const isolated: ChromiumPool = {
      close: vi.fn(),
      withContext(options, run) {
        return pool.withContext(options, async (context) => {
          const open = context.newPage.bind(context);
          vi.spyOn(context, 'newPage').mockImplementation(async () => {
            const page = await open();
            await page.route('**/*', async (route) => {
              const url = route.request().url();
              urls.push(url);
              if (url === short) {
                await route.fulfill({
                  contentType: 'text/html',
                  body: `<script>setTimeout(()=>location.replace('${landing}'),50)</script>`,
                });
              } else if (url === landing) {
                await route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
              } else await route.abort();
            });
            return page;
          });
          return run(context);
        });
      },
    };
    const capturer = createPlaywrightArticleCapturer({
      pool: isolated,
      networkGuard,
      logger,
      proxyConfig,
    });
    const claimed = makeClaimedJob({
      id: 'job-post',
      url: duration > 7200 || clock ? landing : short,
      leaseId: 'lease-post',
    });
    const saveVideo = vi.fn<ServerRunnerClient['saveVideo']>();
    const promoted = kind === 'video';
    const job = { ...claimed.job, pool: promoted ? ('video' as const) : ('article' as const) };
    const submitSnapshot = vi.fn<ServerRunnerClient['submitSnapshot']>().mockResolvedValue({
      outcome: 'cleaned',
      job,
      mediaWorkList: gallery
        ? [
            {
              id: 'photo',
              kind: 'live_photo',
              status: 'pending',
              sourceUrl: asset.posterUrl!,
              motionUrl: asset.sourceUrl,
            },
          ]
        : [asset],
    });
    const completeJob = vi
      .fn<ServerRunnerClient['completeJob']>()
      .mockResolvedValue({ ...job, status: 'completed', docId: 'doc' });
    const serverClient = createStubClient({
      submitSnapshot,
      saveVideo,
      completeJob,
      checkBlobs: (_job, _lease, hashes) => Promise.resolve({ existing: [...hashes], missing: [] }),
    });
    const deps = {
      capturer,
      serverClient,
      networkGuard,
      proxyConfig,
      scratchManager: createScratchManager({ rootDir, failedTtlMs: 60000 }),
      siteSpecs: [],
      captureTimeoutMs: 10000,
      mediaTimeoutMs: 2000,
      leaseRenewIntervalMs: 30000,
      logger,
    };
    return {
      claimed,
      urls,
      asset,
      saveVideo,
      submitSnapshot,
      completeJob,
      run: (claim = claimed) => executeClaimedJob(claim, deps),
    };
  }

  it('waits for promotion and saves the original player on the same lease without loading it again', async () => {
    const { claimed, urls, saveVideo, submitSnapshot, completeJob, run } =
      await postFixture('video');
    const read = vi.spyOn(timelines, 'readVideoTimeline');
    try {
      expect(await run()).toMatchObject({ kind: 'completed', reusedSnapshot: false });
      expect(urls).toEqual([short, landing]);
      expect(submitSnapshot).toHaveBeenCalledOnce();
      const snapshot = submitSnapshot.mock.calls[0]![2];
      expect(snapshot.url).toBe(landing);
      expect(snapshot.mediaHints?.[0]).toMatchObject({ kind: 'video', provider: 'xiaohongshu' });
      expect(read).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledAfter(submitSnapshot);
      expect(saveVideo.mock.calls[0]![0]).toEqual(claimed.lease);
      const cp = saveVideo.mock.calls[0]![1];
      expect(cp).toMatchObject({
        stepName: 'video_capture',
        url: short,
        title: '示例笔记',
        durationSec: 32,
        segments: [{ startSec: 1, endSec: 4, text: '原页面的字幕' }],
        posterBlobHash: TINY_PNG_HASH,
      });
      expect(cp.stepName === 'video_capture' && cp.blobHash).toMatch(/^[a-f0-9]{64}$/);
      expect(completeJob.mock.calls[0]![2]).toEqual([]);
      expect(
        await run({ ...claimed, job: { ...claimed.job, pool: 'video' }, checkpoints: [cp] }),
      ).toMatchObject({ kind: 'completed', reusedSnapshot: true });
      expect(urls).toEqual([short, landing]);
      expect(saveVideo).toHaveBeenCalledOnce();
    } finally {
      read.mockRestore();
    }
  }, 20000);

  it.each(['gallery', 'article'] as const)(
    'never touches the player when cleaning keeps the post as %s',
    async (kind) => {
      const { urls, saveVideo, submitSnapshot, completeJob, run } = await postFixture(kind);
      const read = vi.spyOn(timelines, 'readVideoTimeline');
      try {
        expect(await run()).toMatchObject({ kind: 'completed' });
        expect(urls).toEqual([short, landing]);
        expect(submitSnapshot).toHaveBeenCalledOnce();
        expect(read).not.toHaveBeenCalled();
        expect(saveVideo).not.toHaveBeenCalled();
        const patch = completeJob.mock.calls[0]![2][0];
        if (kind === 'gallery') {
          expect(patch?.mediaId).toBe('photo');
          expect(patch?.motionBlobHash).toMatch(/^[a-f0-9]{64}$/);
        } else expect(patch).toMatchObject({ mediaId: 'main', posterBlobHash: TINY_PNG_HASH });
      } finally {
        read.mockRestore();
      }
    },
    20000,
  );

  it.each([
    { source: 'player', duration: 7201, clock: '' },
    { source: 'post clock', duration: Number.NaN, clock: '2:00:01' },
  ])(
    'asks before downloading when the $source reports over two hours, then resumes without a second clean',
    async ({ duration, clock }) => {
      const { claimed, urls, asset, saveVideo, submitSnapshot, completeJob, run } =
        await postFixture('video', duration, clock);
      const download = vi.spyOn(globalThis, 'fetch');
      try {
        expect(await run()).toEqual({ kind: 'gated', gateReason: 'long_video' });
        expect(download).not.toHaveBeenCalled();
      } finally {
        download.mockRestore();
      }
      if (clock) expect(submitSnapshot.mock.calls[0]![2].mediaHints?.[0]?.durationSec).toBe(7201);
      expect(saveVideo.mock.calls[0]![1]).toEqual({
        stepName: 'video_duration',
        jobId: claimed.job.id,
        durationSec: 7201,
      });
      expect(completeJob).not.toHaveBeenCalled();
      const lease = { ...claimed.lease, leaseId: 'new-lease' };
      expect(
        await run({
          ...claimed,
          lease,
          job: { ...claimed.job, pool: 'video' },
          mediaWorkList: [asset],
          checkpoints: [
            {
              jobId: claimed.job.id,
              stepName: 'video_request',
              longConfirmed: true,
              overwriteVersion: null,
            },
          ],
        }),
      ).toMatchObject({ kind: 'completed' });
      expect(submitSnapshot).toHaveBeenCalledOnce();
      expect(urls).toEqual([landing, landing]);
      expect(saveVideo.mock.calls[1]![0]).toEqual(lease);
      expect(saveVideo.mock.calls[1]![1]).toMatchObject({
        stepName: 'video_capture',
        durationSec: 7201,
        segments: [{ text: '原页面的字幕' }],
      });
    },
    20000,
  );
});
