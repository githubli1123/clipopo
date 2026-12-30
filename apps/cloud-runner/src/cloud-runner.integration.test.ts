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
import { createPlaywrightArticleCapturer } from './browser/playwright-capturer.js';
import type { ServerRunnerClient } from './client/server-runner-client.js';
import { createRunnerNetworkGuard } from './security/network-guard.js';
import { executeClaimedArticleJob } from './worker/job-executor.js';
import { createScratchManager } from './workspace/scratch-manager.js';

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

    const outcome = await executeClaimedArticleJob(claimed, {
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

    const challengeOutcome = await executeClaimedArticleJob(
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

    const loginOutcome = await executeClaimedArticleJob(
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

    const outcome = await executeClaimedArticleJob(claimed, {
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

    const outcome = await executeClaimedArticleJob(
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
