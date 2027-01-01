import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type {
  AuthSessionResponse,
  BlobDownloadUrlResponse,
  ClaimClipJobResponse,
  ClipJobDto,
  DeviceListResponse,
  ListClipJobsResponse,
  ResultEnvelope,
  RestoreDocumentsResponse,
  SubmitClipJob,
  SubmitClipJobResult,
  SubmitHtmlSnapshotResponse,
  SyncPullResponse,
  SyncPushAck,
  SyncPushResponse,
} from '@clipopo/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSiteSpecRegistry } from './clip/site-spec-registry.js';
import { createPgDb, type PgDbConnection } from './db/client.js';
import { siteEgressPolicies } from './db/schema.js';
import { loadDotEnvFiles, loadTestDatabaseUrl } from './env.js';
import { createServerApp, type ServerApp, type ServerAppDeps } from './http.js';
import { createPgRepositories } from './repositories/pg-repositories.js';
import { LocalCloudBlobStorage } from './storage/local-blob-storage.js';
import { purgeExpiredRecycleBinAndOrphanBlobs } from './storage/recycle-janitor.js';
import { resetTestDatabase } from './test/test-db.js';

const RUNNER_TOKEN = 'cloud-runner-secret-token-32-chars';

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

const tempDirs: string[] = [];
let pgConn: PgDbConnection;

beforeAll(() => {
  loadDotEnvFiles();
  pgConn = createPgDb(loadTestDatabaseUrl());
});

beforeEach(async () => {
  await resetTestDatabase(pgConn.db);
});

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await pgConn.close();
});

async function createTestContext(overrides?: Partial<ServerAppDeps>): Promise<{
  app: ServerApp;
  blobStorage: LocalCloudBlobStorage;
  now: () => Date;
  advanceMs: (deltaMs: number) => void;
  cleanup: () => void;
}> {
  let currentTimeMs = Date.parse('2026-12-29T10:00:00.000Z');
  const now = () => new Date(currentTimeMs);
  const advanceMs = (deltaMs: number) => {
    currentTimeMs += deltaMs;
  };
  const blobDir = await mkdtemp(join(tmpdir(), 'clipopo-jobs-test-'));
  tempDirs.push(blobDir);
  const blobStorage = new LocalCloudBlobStorage(blobDir);
  const logger = createNoopLogger();
  const siteSpecRegistry = await createSiteSpecRegistry(logger);
  const app = createServerApp(logger, {
    jwtSecret: 'test-jwt-secret-key-at-least-32-chars',
    runnerToken: RUNNER_TOKEN,
    repos: createPgRepositories(pgConn.db),
    blobStorage,
    siteSpecRegistry,
    clock: now,
    ...overrides,
  });
  return { app, blobStorage, now, advanceMs, cleanup: () => siteSpecRegistry.close() };
}

async function jsonEnv<T>(res: Response): Promise<ResultEnvelope<T>> {
  return (await res.json()) as ResultEnvelope<T>;
}

async function registerUser(
  app: ServerApp,
  email: string,
  deviceName: string,
  platform: 'desktop_mac' | 'desktop_win' | 'mobile' = 'desktop_mac',
): Promise<AuthSessionResponse> {
  const res = await app.request('/v1/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'password123', deviceName, platform }),
  });
  const env = await jsonEnv<AuthSessionResponse>(res);
  if (!env.ok) throw new Error(`register failed: ${env.error.message}`);
  return env.value;
}

async function loginDevice(
  app: ServerApp,
  email: string,
  deviceName: string,
  platform: 'desktop_mac' | 'desktop_win' | 'mobile' = 'desktop_win',
): Promise<AuthSessionResponse> {
  const res = await app.request('/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'password123', deviceName, platform }),
  });
  const env = await jsonEnv<AuthSessionResponse>(res);
  if (!env.ok) throw new Error(`login failed: ${env.error.message}`);
  return env.value;
}

async function uploadBlob(
  app: ServerApp,
  token: string,
  content: string,
  mimeType = 'image/png',
): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  const hash = createHash('sha256').update(bytes).digest('hex');
  const res = await app.request(`/v1/blobs/${hash}`, {
    method: 'PUT',
    headers: { 'content-type': mimeType, authorization: `Bearer ${token}` },
    body: bytes,
  });
  expect(res.status).toBe(200);
  return hash;
}

const SAMPLE_ARTICLE_HTML = `<!doctype html><html><head><title>Server Cleaned Post</title></head><body>
  <article>
    <h1>Server Cleaned Post</h1>
    <p>${'Detailed technical explanation about server-authoritative article cleaning and media manifests. '.repeat(3)}</p>
    <img src="https://cdn.example.org/photo.png" alt="Hero" />
    <video controls src="https://cdn.example.org/large-demo.mp4" poster="https://cdn.example.org/poster.jpg" title="Large Demo"></video>
  </article>
</body></html>`;

function jobsApi(app: ServerApp, token: string) {
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
  const submit = (url: string, options: Partial<SubmitClipJob> = {}) =>
    app.request('/v1/clip-jobs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ url, ...options }),
    });
  const get = (query = '') => app.request(`/v1/clip-jobs${query}`, { headers });
  return {
    submit,
    get,
    async accepted(url: string, options: Partial<SubmitClipJob> = {}) {
      const result = await jsonEnv<SubmitClipJobResult>(await submit(url, options));
      if (!result.ok || result.value.code !== 'ACCEPTED') throw new Error('Job not accepted');
      return result.value.job;
    },
    async list(query = '') {
      const result = await jsonEnv<ListClipJobsResponse>(await get(query));
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    },
  };
}

async function runnerPost<T>(app: ServerApp, path: string, body: unknown) {
  const result = await jsonEnv<T>(
    await app.request(`/v1/runner/jobs/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
      body: JSON.stringify(body),
    }),
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('Signed-in clip job history and duplicate choices', () => {
  it('lets a replacement cloud worker resume after a lease expires, and records a deleted overwrite target as a failed job', async () => {
    const { app, advanceMs, cleanup } = await createTestContext();
    try {
      const owner = await registerUser(app, 'interrupted@example.org', 'Phone', 'mobile');
      const api = jobsApi(app, owner.accessToken);
      const url = 'https://example.org/resume';
      const job = await api.accepted(url, { targetRunner: 'cloud' });
      async function claim() {
        const { claimed } = await runnerPost<ClaimClipJobResponse>(app, 'claim', {});
        if (!claimed) throw new Error('expected a runnable job');
        return claimed;
      }
      const original = await claim();
      await runnerPost(app, job.id + '/snapshot', {
        leaseId: original.lease.leaseId,
        snapshot: { url, html: SAMPLE_ARTICLE_HTML },
      });
      advanceMs(61_000);
      const replacement = await claim();
      expect(replacement.job.id).toBe(job.id);
      expect(replacement.lease.leaseId).not.toBe(original.lease.leaseId);
      expect(replacement.mediaWorkList?.length).toBeGreaterThan(0);
      const done = await runnerPost<{ job: ClipJobDto }>(app, job.id + '/complete', {
        leaseId: replacement.lease.leaseId,
      });
      if (done.job.status !== 'completed') throw new Error('Expected a completed document');
      const docId = done.job.docId;
      const overwrite = await api.accepted(url, { overwriteDocId: docId, targetRunner: 'cloud' });
      const {
        lease: { leaseId },
      } = await claim();
      await runnerPost(app, overwrite.id + '/snapshot', {
        leaseId,
        snapshot: { url, html: SAMPLE_ARTICLE_HTML },
      });
      const headers = {
        authorization: 'Bearer ' + owner.accessToken,
        'content-type': 'application/json',
      };
      const deleted = await jsonEnv<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            docs: [
              {
                id: docId,
                kind: 'article_clip',
                title: 'Deleted',
                contentMd: '',
                tags: [],
                assetHashes: [],
                wordCount: 0,
                deleted: true,
                baseVersion: 1,
              },
            ],
          }),
        }),
      );
      expect(deleted.ok && deleted.value.synced).toHaveLength(1);
      const result = await runnerPost<{ job: ClipJobDto }>(app, overwrite.id + '/complete', {
        leaseId,
      });
      expect(result.job).toMatchObject({
        status: 'failed',
        failedStage: 'committing',
        errorCode: 'NOT_FOUND',
      });
      const pull = await jsonEnv<SyncPullResponse>(
        await app.request('/v1/sync/pull?cursor=0', { headers }),
      );
      if (!pull.ok) throw new Error(pull.error.message);
      expect(pull.value.docs).toMatchObject([{ id: docId }]);
      expect(pull.value.docs[0]?.deletedAt).toBeTypeOf('string');
      advanceMs(61_000);
      expect((await runnerPost<ClaimClipJobResponse>(app, 'claim', {})).claimed).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('pages by creation time and ID across updates without leaking another account or the lease', async () => {
    const { app, advanceMs, cleanup } = await createTestContext();
    try {
      const owner = await registerUser(app, 'owner@example.com', 'Mac');
      const other = await registerUser(app, 'other@example.com', 'Mac');
      const api = jobsApi(app, owner.accessToken);
      const otherApi = jobsApi(app, other.accessToken);
      expect((await app.request('/v1/clip-jobs')).status).toBe(401);
      expect(await api.list()).toEqual({ jobs: [], nextCursor: null });

      const oldest = await api.accepted('https://example.com/first', { targetRunner: 'cloud' });
      const { claimed } = await runnerPost<ClaimClipJobResponse>(app, 'claim', {});
      if (!claimed) throw new Error('Expected the first job to be leased');
      const first = await api.list();
      expect(first.jobs[0]).toMatchObject({ status: 'leased', id: oldest.id });
      expect(JSON.stringify(first)).not.toContain(claimed.lease.leaseId);

      advanceMs(1);
      const tied = await Promise.all(
        ['one', 'two', 'three'].map((slug) => api.accepted(`https://example.com/${slug}`)),
      );
      const ids = tied
        .map((job) => job.id)
        .sort()
        .reverse();
      const foreign = await otherApi.accepted('https://example.com/first');
      const page1 = await api.list('?limit=2');
      expect(page1.jobs.map((job) => job.id)).toEqual(ids.slice(0, 2));
      expect(page1.nextCursor).toBe(ids[1]);

      advanceMs(1);
      await api.accepted('https://example.com/newer');
      const failure = {
        errorCode: 'INVALID_INPUT',
        failedStage: 'loading',
        errorMessage: 'Article fetch timed out',
      };
      await runnerPost(app, `${oldest.id}/fail`, { leaseId: claimed.lease.leaseId, ...failure });
      const page2 = await api.list(`?limit=2&cursor=${page1.nextCursor}`);
      expect(page2.jobs.map((job) => job.id)).toEqual([ids[2], oldest.id]);
      expect(page2.nextCursor).toBeNull();
      expect(page2.jobs[1]).toMatchObject({ status: 'failed', ...failure });
      expect((await otherApi.list()).jobs).toEqual([foreign]);
      expect((await api.get(`?cursor=${foreign.id}`)).status).toBe(400);
      expect((await api.get('?cursor=unknown')).status).toBe(400);
      expect((await api.get('?limit=101')).status).toBe(400);
      expect((await api.get('?limit=0')).status).toBe(400);
    } finally {
      cleanup();
    }
  });

  it('recognizes both ends of a redirect and never merges a new copy into an overwrite', async () => {
    const { app, advanceMs, cleanup } = await createTestContext();
    try {
      const owner = await registerUser(app, 'copies@example.com', 'Phone', 'mobile');
      const other = await registerUser(app, 'stranger@example.com', 'Mac');
      const api = jobsApi(app, owner.accessToken);
      const shortUrl = 'https://share.example.org/s/5';
      const finalUrl = 'https://blog.example.org/post/?z=2&sig=ab%20cd&utm_source=share#top';
      const finish = async (job: ClipJobDto) => {
        const { claimed } = await runnerPost<ClaimClipJobResponse>(app, 'claim', {});
        if (!claimed) throw new Error('Expected a queued article');
        expect(claimed.job.id).toBe(job.id);
        const { leaseId } = claimed.lease;
        await runnerPost(app, `${job.id}/snapshot`, {
          leaseId,
          snapshot: { url: finalUrl, html: SAMPLE_ARTICLE_HTML },
        });
        const done = await runnerPost<{ job: ClipJobDto }>(app, `${job.id}/complete`, { leaseId });
        if (done.job.status !== 'completed') throw new Error('Expected a completed job');
        return done.job.docId;
      };

      const [initial, repeat] = await Promise.all([
        api.accepted(shortUrl),
        api.accepted(`${shortUrl}?utm_source=copy`),
      ]);
      expect(repeat.id).toBe(initial.id);
      const docId = await finish(initial);
      const duplicate = { code: 'DUPLICATE_BOOKMARK', docId };
      const canonical = 'https://blog.example.org/post?sig=ab+cd&z=2';
      for (const url of [shortUrl, finalUrl, canonical]) {
        const result = await jsonEnv<SubmitClipJobResult>(await api.submit(url));
        expect(result.ok && result.value).toEqual(duplicate);
      }
      const overwrite = { overwriteDocId: docId };
      const copy = { saveAsNew: true, folderPath: '单独保存' };
      expect((await api.submit(shortUrl, { ...overwrite, ...copy })).status).toBe(400);
      const otherApi = jobsApi(app, other.accessToken);
      expect((await otherApi.submit(shortUrl, overwrite)).status).toBe(404);

      const [newJob, sameNewJob] = await Promise.all([
        api.accepted(shortUrl, copy),
        api.accepted(shortUrl, copy),
      ]);
      expect(sameNewJob.id).toBe(newJob.id);
      advanceMs(1);
      const [replaceJob, sameReplaceJob] = await Promise.all([
        api.accepted(shortUrl, overwrite),
        api.accepted(shortUrl, overwrite),
      ]);
      expect(sameReplaceJob.id).toBe(replaceJob.id);
      expect(replaceJob.id).not.toBe(newJob.id);
      const normal = await jsonEnv<SubmitClipJobResult>(await api.submit(shortUrl));
      expect(normal.ok && normal.value).toEqual(duplicate);
      const copyId = await finish(newJob);
      expect(copyId).not.toBe(docId);
      const pull = await jsonEnv<SyncPullResponse>(
        await app.request('/v1/sync/pull', {
          headers: { authorization: `Bearer ${owner.accessToken}` },
        }),
      );
      expect(pull.ok && pull.value.docs).toMatchObject([
        { id: docId, version: 1, sourceUrl: finalUrl, folderPath: null },
        { id: copyId, version: 1, sourceUrl: finalUrl, folderPath: copy.folderPath },
      ]);
      expect((await api.list()).jobs.filter((job) => job.status === 'completed')).toHaveLength(2);
    } finally {
      cleanup();
    }
  });
});

describe('Phase 1.3 multi-device clip jobs, server cleaning, and cloud-authoritative sync', () => {
  it('runs end-to-end submit, claim, server clean, <=25 MiB cloud blob verification, atomic commit, idempotent complete, and /v1/sync/pull', async () => {
    const { app, cleanup } = await createTestContext();
    try {
      await pgConn.db.insert(siteEgressPolicies).values({
        id: 'pol-1',
        hostPattern: 'blog.example.org',
        pool: 'article',
        mode: 'residential_proxy',
        proxyGroup: 'cn-res-1',
        enabled: true,
      });

      const userA = await registerUser(app, 'a@example.com', 'Mobile', 'mobile');
      const userB = await registerUser(app, 'b@example.com', 'UserB Mac', 'desktop_mac');

      // Submit from mobile (no desktop online -> CloudRunner claims in 0ms)
      const submit1 = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${userA.accessToken}`,
          },
          body: JSON.stringify({
            url: 'https://blog.example.org/post/?utm_source=share#top',
            folderPath: ' 研究 / AI ',
          }),
        }),
      );
      expect(submit1.ok && submit1.value.code).toBe('ACCEPTED');
      if (!submit1.ok || submit1.value.code !== 'ACCEPTED') return;
      const jobId = submit1.value.job.id;
      expect(submit1.value.job.canonicalUrl).toBe('https://blog.example.org/post');

      // Concurrent duplicate submission coalesces to the exact same active job
      const submitDup = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${userA.accessToken}`,
          },
          body: JSON.stringify({ url: 'https://blog.example.org/post?utm_medium=ios' }),
        }),
      );
      expect(submitDup.ok && submitDup.value.code === 'ACCEPTED' && submitDup.value.job.id).toBe(
        jobId,
      );

      // Account B cannot read or claim Account A's job
      const crossRead = await app.request(`/v1/clip-jobs/${jobId}`, {
        headers: { authorization: `Bearer ${userB.accessToken}` },
      });
      expect(crossRead.status).toBe(404);
      const claimB = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${userB.accessToken}`,
          },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      expect(claimB.ok && claimB.value.claimed).toBeNull();

      // CloudRunner claims immediately (no desktop online for userA) and receives egress policy
      const claimCloud = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({ pools: ['article'], ownerId: 'cloud:worker-1' }),
        }),
      );
      expect(claimCloud.ok && claimCloud.value.claimed?.job.id).toBe(jobId);
      if (!claimCloud.ok || !claimCloud.value.claimed) return;
      expect(claimCloud.value.claimed.egress).toEqual({
        mode: 'residential_proxy',
        proxyGroup: 'cn-res-1',
      });
      const leaseId = claimCloud.value.claimed.lease.leaseId;

      // Runner submits HTML snapshot -> server cleans via clipDocument and returns mediaWorkList
      const snapRes = await jsonEnv<SubmitHtmlSnapshotResponse>(
        await app.request(`/v1/runner/jobs/${jobId}/snapshot`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${RUNNER_TOKEN}`,
            'x-runner-owner': 'cloud:worker-1',
          },
          body: JSON.stringify({
            leaseId,
            snapshot: { url: 'https://blog.example.org/post', html: SAMPLE_ARTICLE_HTML },
          }),
        }),
      );
      expect(snapRes.ok && snapRes.value.outcome).toBe('cleaned');
      if (!snapRes.ok || snapRes.value.outcome !== 'cleaned') return;
      expect(snapRes.value.mediaWorkList).toHaveLength(2);
      const imgMediaId = snapRes.value.mediaWorkList.find((m) => m.kind === 'image')!.id;
      const vidMediaId = snapRes.value.mediaWorkList.find((m) => m.kind === 'video')!.id;

      // Upload image + poster to userA blobs; video (>25 MiB) is NOT uploaded to cloud blobs
      const imgHash = await uploadBlob(app, userA.accessToken, 'hero-image-bytes', 'image/png');
      const posterHash = await uploadBlob(app, userA.accessToken, 'poster-bytes', 'image/jpeg');
      const unuploadedVideoHash = 'f'.repeat(64);

      const complete1 = await jsonEnv<{ job: ClipJobDto }>(
        await app.request(`/v1/runner/jobs/${jobId}/complete`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${RUNNER_TOKEN}`,
            'x-runner-owner': 'cloud:worker-1',
          },
          body: JSON.stringify({
            leaseId,
            mediaUpdates: [
              { mediaId: imgMediaId, status: 'local', blobHash: imgHash },
              {
                mediaId: vidMediaId,
                status: 'local',
                archiveState: 'archived',
                blobHash: unuploadedVideoHash,
                posterBlobHash: posterHash,
              },
            ],
          }),
        }),
      );
      expect(complete1.ok && complete1.value.job.status).toBe('completed');
      if (!complete1.ok || complete1.value.job.status !== 'completed') return;
      const docId = complete1.value.job.docId;

      // Duplicate complete is idempotent and keeps the same docId
      const complete2 = await jsonEnv<{ job: ClipJobDto }>(
        await app.request(`/v1/runner/jobs/${jobId}/complete`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${RUNNER_TOKEN}`,
            'x-runner-owner': 'cloud:worker-1',
          },
          body: JSON.stringify({ leaseId, mediaUpdates: [] }),
        }),
      );
      expect(
        complete2.ok && complete2.value.job.status === 'completed' && complete2.value.job.docId,
      ).toBe(docId);

      // Re-submitting already collected URL returns DUPLICATE_BOOKMARK with docId
      const reBookmark = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${userA.accessToken}`,
          },
          body: JSON.stringify({ url: 'https://blog.example.org/post' }),
        }),
      );
      expect(reBookmark.ok && reBookmark.value).toEqual({ code: 'DUPLICATE_BOOKMARK', docId });

      // Client pulls via /v1/sync/pull -> receives folderPath, rewritten image blob://, and remote_only for unuploaded video
      const pull = await jsonEnv<SyncPullResponse>(
        await app.request('/v1/sync/pull?cursor=0', {
          headers: { authorization: `Bearer ${userA.accessToken}` },
        }),
      );
      expect(pull.ok && pull.value.docs).toHaveLength(1);
      if (!pull.ok) return;
      const doc = pull.value.docs[0]!;
      expect(doc.id).toBe(docId);
      expect(doc.folderPath).toBe('研究/AI');
      expect(doc.contentMd).toContain(`blob://${imgHash}`);
      const videoEntry = doc.mediaManifest?.find((m) => m.id === vidMediaId);
      expect(videoEntry?.blobHash).toBeNull();
      expect(videoEntry?.status).toBe('remote_only');
      expect(videoEntry?.posterBlobHash).toBe(posterHash);
      expect(doc.assetHashes).toEqual(expect.arrayContaining([imgHash, posterHash]));
      expect(doc.assetHashes).not.toContain(unuploadedVideoHash);
    } finally {
      cleanup();
    }
  });

  it('enforces multi-computer primary->backup priority, 15s grace window, single-device pinning, reorder, and device revocation lease release', async () => {
    const { app, advanceMs, cleanup } = await createTestContext();
    try {
      const mac1 = await registerUser(app, 'multi@example.com', 'Primary Mac', 'desktop_mac');
      const win2 = await loginDevice(app, 'multi@example.com', 'Backup Win', 'desktop_win');
      const laptop3 = await loginDevice(app, 'multi@example.com', 'Reader Laptop', 'desktop_mac');
      const phone = await loginDevice(app, 'multi@example.com', 'Phone', 'mobile');

      // Disable background runner on reading-only laptop3 and rename mac1
      const patchLaptop = await app.request(`/v1/devices/${laptop3.device.id}`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${mac1.accessToken}`,
        },
        body: JSON.stringify({ name: 'Read-Only Air', runnerEnabled: false }),
      });
      expect(patchLaptop.status).toBe(200);

      const listRes = await jsonEnv<DeviceListResponse>(
        await app.request('/v1/devices', {
          headers: { authorization: `Bearer ${phone.accessToken}` },
        }),
      );
      expect(
        listRes.ok && listRes.value.devices.find((d) => d.id === mac1.device.id)?.runnerOrder,
      ).toBe(1);
      expect(
        listRes.ok && listRes.value.devices.find((d) => d.id === win2.device.id)?.runnerOrder,
      ).toBe(2);
      expect(
        listRes.ok && listRes.value.devices.find((d) => d.id === laptop3.device.id)?.runnerEnabled,
      ).toBe(false);
      expect(
        listRes.ok && listRes.value.devices.find((d) => d.id === phone.device.id)?.runnerEnabled,
      ).toBe(false);

      // 1. Mobile submits an auto job while both mac1 (#1) and win2 (#2) are online
      const submitAuto = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${phone.accessToken}`,
          },
          body: JSON.stringify({ url: 'https://example.com/auto-1' }),
        }),
      );
      expect(submitAuto.ok && submitAuto.value.code).toBe('ACCEPTED');
      if (!submitAuto.ok || submitAuto.value.code !== 'ACCEPTED') return;
      const autoJobId = submitAuto.value.job.id;

      // Backup win2 (#2) and CloudRunner CANNOT steal during 15s grace window while mac1 (#1) is online
      const winEarly = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${win2.accessToken}`,
          },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      expect(winEarly.ok && winEarly.value.claimed).toBeNull();

      const cloudEarly = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      expect(cloudEarly.ok && cloudEarly.value.claimed).toBeNull();

      // Primary mac1 (#1) claims it immediately
      const macClaim = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mac1.accessToken}`,
          },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      expect(macClaim.ok && macClaim.value.claimed?.job.id).toBe(autoJobId);

      // 2. Pinned single-device job for win2 (#2) is NOT claimable by mac1 (#1) or CloudRunner
      const submitPinned = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${win2.accessToken}`,
          },
          body: JSON.stringify({
            url: 'https://example.com/pinned-win2',
            targetRunner: 'desktop',
            targetDeviceId: win2.device.id,
          }),
        }),
      );
      expect(submitPinned.ok && submitPinned.value.code).toBe('ACCEPTED');
      if (!submitPinned.ok || submitPinned.value.code !== 'ACCEPTED') return;
      const pinnedJobId = submitPinned.value.job.id;

      const macTryPinned = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mac1.accessToken}`,
          },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      expect(macTryPinned.ok && macTryPinned.value.claimed).toBeNull();

      const winClaimPinned = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${win2.accessToken}`,
          },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      expect(winClaimPinned.ok && winClaimPinned.value.claimed?.job.id).toBe(pinnedJobId);

      // 3. Revoking mac1 immediately invalidates mac1's JWT (401) and releases autoJobId so win2 claims it in 0ms
      const revokeRes = await app.request(`/v1/devices/${mac1.device.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${phone.accessToken}` },
      });
      expect(revokeRes.status).toBe(200);

      const macAfterRevoke = await app.request('/v1/auth/me', {
        headers: { authorization: `Bearer ${mac1.accessToken}` },
      });
      expect(macAfterRevoke.status).toBe(401);

      // win2 immediately picks up the released autoJobId (0ms skip)
      const winTakeoverReleased = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${win2.accessToken}`,
          },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      expect(winTakeoverReleased.ok && winTakeoverReleased.value.claimed?.job.id).toBe(autoJobId);

      // 4. Advance past 60s offline/lease TTL -> win2's uncompleted auto-1 expires to CloudRunner, AND new offline auto job goes to CloudRunner in 0ms
      advanceMs(65_000);
      const cloudRelayAuto = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      expect(cloudRelayAuto.ok && cloudRelayAuto.value.claimed?.job.id).toBe(autoJobId);

      const submitOffline = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${phone.accessToken}`,
          },
          body: JSON.stringify({ url: 'https://example.com/cloud-fallback' }),
        }),
      );
      expect(submitOffline.ok && submitOffline.value.code).toBe('ACCEPTED');
      const cloudClaim = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      expect(cloudClaim.ok && cloudClaim.value.claimed?.job.url).toBe(
        'https://example.com/cloud-fallback',
      );

      // Reorder test with a new desktop
      const macNew = await loginDevice(app, 'multi@example.com', 'Mac Mini', 'desktop_mac');
      const reorderRes = await jsonEnv<DeviceListResponse>(
        await app.request('/v1/devices/runner-order', {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${phone.accessToken}`,
          },
          body: JSON.stringify({ orderedDeviceIds: [macNew.device.id, win2.device.id] }),
        }),
      );
      expect(
        reorderRes.ok &&
          reorderRes.value.devices.find((d) => d.id === macNew.device.id)?.runnerOrder,
      ).toBe(1);
    } finally {
      cleanup();
    }
  });

  it('rejects expired lease writes, relays verified checkpoints to next runner, and cascades gates before quiet waiting_human takeover', async () => {
    const { app, advanceMs, cleanup } = await createTestContext();
    try {
      const mac1 = await registerUser(app, 'relay@example.com', 'Mac1', 'desktop_mac');
      const win2 = await loginDevice(app, 'relay@example.com', 'Win2', 'desktop_win');

      // Part A: Lease expiry + checkpoint relay
      const sub = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mac1.accessToken}`,
          },
          body: JSON.stringify({ url: 'https://blog.example.org/relay-post' }),
        }),
      );
      if (!sub.ok || sub.value.code !== 'ACCEPTED') throw new Error('submit failed');
      const jobId = sub.value.job.id;

      const c1 = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mac1.accessToken}`,
          },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      if (!c1.ok || !c1.value.claimed) throw new Error('claim 1 failed');
      const oldLeaseId = c1.value.claimed.lease.leaseId;

      // mac1 submits snapshot -> server cleans and stores html_snapshot + media_manifest checkpoints
      const snap = await jsonEnv<SubmitHtmlSnapshotResponse>(
        await app.request(`/v1/runner/jobs/${jobId}/snapshot`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mac1.accessToken}`,
          },
          body: JSON.stringify({
            leaseId: oldLeaseId,
            snapshot: { url: 'https://blog.example.org/relay-post', html: SAMPLE_ARTICLE_HTML },
          }),
        }),
      );
      expect(snap.ok && snap.value.outcome).toBe('cleaned');

      // mac1 sleeps -> lease expires (61s), win2 refreshes heartbeat and claims relay
      advanceMs(61_000);
      await app.request('/v1/devices/heartbeat', {
        method: 'POST',
        headers: { authorization: `Bearer ${win2.accessToken}` },
      });

      const c2 = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${win2.accessToken}`,
          },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      expect(c2.ok && c2.value.claimed?.job.id).toBe(jobId);
      if (!c2.ok || !c2.value.claimed) return;
      expect(c2.value.claimed.lease.leaseId).not.toBe(oldLeaseId);
      expect(c2.value.claimed.checkpoints.map((cp) => cp.stepName).sort()).toEqual([
        'html_snapshot',
        'media_manifest',
      ]);
      expect(c2.value.claimed.mediaWorkList?.length).toBeGreaterThan(0);

      // Stale leaseId from awakened mac1 is rejected with 409 CONFLICT
      const staleRenew = await app.request(`/v1/runner/jobs/${jobId}/renew`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${mac1.accessToken}`,
        },
        body: JSON.stringify({ leaseId: oldLeaseId }),
      });
      expect(staleRenew.status).toBe(409);

      // win2 completes with partial failure on one asset -> degradedReasons records MEDIA_ARCHIVE_FAILED
      const imgId = c2.value.claimed.mediaWorkList!.find((m) => m.kind === 'image')!.id;
      const done = await jsonEnv<{ job: ClipJobDto }>(
        await app.request(`/v1/runner/jobs/${jobId}/complete`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${win2.accessToken}`,
          },
          body: JSON.stringify({
            leaseId: c2.value.claimed.lease.leaseId,
            mediaUpdates: [{ mediaId: imgId, status: 'failed' }],
          }),
        }),
      );
      expect(done.ok && done.value.job.status).toBe('completed');
      expect(done.ok && done.value.job.degradedReasons).toContain('MEDIA_ARCHIVE_FAILED');

      // Part B: Cascade-first gate handling -> mac1 hits login_required -> cascades to online win2 -> win2 also hits gate -> quiet waiting_human -> takeover
      await app.request('/v1/devices/heartbeat', {
        method: 'POST',
        headers: { authorization: `Bearer ${mac1.accessToken}` },
      });
      const gateSub = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mac1.accessToken}`,
          },
          body: JSON.stringify({ url: 'https://members.example.org/secret' }),
        }),
      );
      if (!gateSub.ok || gateSub.value.code !== 'ACCEPTED') throw new Error('gate submit failed');
      const gateJobId = gateSub.value.job.id;

      const gClaim1 = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mac1.accessToken}`,
          },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      if (!gClaim1.ok || !gClaim1.value.claimed) throw new Error('gate claim1 failed');

      // mac1 reports login_required -> win2 is online, so job cascades back to queued (NOT waiting_human yet)
      const gate1 = await jsonEnv<{ job: ClipJobDto }>(
        await app.request(`/v1/runner/jobs/${gateJobId}/gate`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mac1.accessToken}`,
          },
          body: JSON.stringify({
            leaseId: gClaim1.value.claimed.lease.leaseId,
            gateReason: 'login_required',
            title: 'Members Only',
          }),
        }),
      );
      expect(gate1.ok && gate1.value.job.status).toBe('queued');

      // win2 claims immediately (mac1 is in failedDeviceIds) and also reports login_required -> cascade exhausted -> waiting_human with stub doc
      const gClaim2 = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${win2.accessToken}`,
          },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      if (!gClaim2.ok || !gClaim2.value.claimed) throw new Error('gate claim2 failed');

      const gate2 = await jsonEnv<{ job: ClipJobDto }>(
        await app.request(`/v1/runner/jobs/${gateJobId}/gate`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${win2.accessToken}`,
          },
          body: JSON.stringify({
            leaseId: gClaim2.value.claimed.lease.leaseId,
            gateReason: 'login_required',
            title: 'Members Only',
          }),
        }),
      );
      expect(gate2.ok && gate2.value.job.status).toBe('waiting_human');
      expect(gate2.ok && gate2.value.job.docId).toBeTruthy();

      // User clicks takeover on win2 -> gets human lease; if abandoned past 10m it reverts to waiting_human; re-takeover succeeds
      const take1 = await jsonEnv<{ claimed: NonNullable<ClaimClipJobResponse['claimed']> }>(
        await app.request(`/v1/clip-jobs/${gateJobId}/takeover`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${win2.accessToken}`,
          },
          body: JSON.stringify({}),
        }),
      );
      expect(take1.ok && take1.value.claimed.job.status).toBe('capturing');

      advanceMs(11 * 60_000);
      const take2 = await jsonEnv<{ claimed: NonNullable<ClaimClipJobResponse['claimed']> }>(
        await app.request(`/v1/clip-jobs/${gateJobId}/takeover`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mac1.accessToken}`,
          },
          body: JSON.stringify({}),
        }),
      );
      expect(take2.ok && take2.value.claimed.lease.ownerId).toBe(`device:${mac1.device.id}`);
    } finally {
      cleanup();
    }
  });

  it('serves a single byte range to mobile video players only while the local download URL is valid', async () => {
    const { app, advanceMs, cleanup } = await createTestContext();
    try {
      const { accessToken } = await registerUser(app, 'seek@example.com', 'Phone', 'mobile');
      const hash = await uploadBlob(app, accessToken, '0123456789', 'video/mp4');
      const result = await jsonEnv<BlobDownloadUrlResponse>(
        await app.request(`/v1/blobs/${hash}/download-url`, {
          headers: { authorization: `Bearer ${accessToken}` },
        }),
      );
      if (!result.ok) throw new Error(result.error.message);
      const path = new URL(result.value.url).pathname;
      const readRange = (range: string) => app.request(path, { headers: { range } });
      const full = await app.request(path);
      expect(full.status).toBe(200);
      expect(full.headers.get('accept-ranges')).toBe('bytes');
      expect(await full.text()).toBe('0123456789');
      for (const [range, expected, span] of [
        ['bytes=0-', '0123456789', '0-9'],
        ['bytes=5-7', '567', '5-7'],
        ['bytes=8-999', '89', '8-9'],
        ['bytes=-3', '789', '7-9'],
      ] as const) {
        const response = await readRange(range);
        expect(response.status).toBe(206);
        expect(response.headers.get('content-type')).toBe('video/mp4');
        expect(response.headers.get('content-range')).toBe(`bytes ${span}/10`);
        expect(response.headers.get('content-length')).toBe(String(expected.length));
        expect(await response.text()).toBe(expected);
      }
      const beyond = await readRange('bytes=10-');
      expect(beyond.status).toBe(416);
      expect(beyond.headers.get('content-range')).toBe('bytes */10');
      expect(await beyond.text()).toBe('');
      expect((await readRange('bytes=0-1,4-5')).status).toBe(200);
      const conditional = await app.request(path, {
        headers: { range: 'bytes=2-3', 'if-range': '"old"' },
      });
      expect(conditional.status).toBe(200);
      expect(await conditional.text()).toBe('0123456789');
      advanceMs(86400000);
      const expired = await readRange('bytes=1-');
      expect(expired.status).toBe(401);
      expect(expired.headers.has('content-range')).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('enforces partial metadata/media updates, baseVersion body protection with rollback snapshot, non-resurrection of deleted docs, signed blob URLs, and 4-source orphan blob GC', async () => {
    const { app, blobStorage, now, advanceMs, cleanup } = await createTestContext();
    try {
      const user = await registerUser(app, 'sync-lww@example.com', 'Mac', 'desktop_mac');
      const token = user.accessToken;

      const sharedBlob = await uploadBlob(app, token, 'shared-asset-bytes', 'image/png');
      const expiredOnlyBlob = await uploadBlob(app, token, 'expired-only-bytes', 'image/png');
      const activeCheckpointBlob = await uploadBlob(app, token, 'active-cp-bytes', 'audio/mpeg');
      const posterBlob = await uploadBlob(app, token, 'poster-backfill-bytes', 'image/jpeg');

      // Short-lived signed local blob URL works without Bearer token, rejects tampered & expired tokens
      const urlRes = await jsonEnv<BlobDownloadUrlResponse>(
        await app.request(`/v1/blobs/${sharedBlob}/download-url`, {
          headers: { authorization: `Bearer ${token}` },
        }),
      );
      expect(urlRes.ok).toBe(true);
      if (!urlRes.ok) return;
      const signedPath = new URL(urlRes.value.url).pathname;
      const dlOk = await app.request(signedPath);
      expect(dlOk.status).toBe(200);
      expect(await dlOk.text()).toBe('shared-asset-bytes');
      expect((await app.request(`${signedPath}tampered`)).status).toBe(401);

      const expiringDoc = {
        id: 'doc-del',
        kind: 'article_clip',
        title: 'Will Expire',
        contentMd: `![s](blob://${sharedBlob}) ![o](blob://${expiredOnlyBlob})`,
        tags: [],
        wordCount: 4,
        assetHashes: [sharedBlob, expiredOnlyBlob],
        baseVersion: 0,
      };
      // Push two docs: doc-keep (shares sharedBlob) and doc-del (has sharedBlob + expiredOnlyBlob)
      await app.request('/v1/sync/push', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({
          docs: [
            {
              id: 'doc-keep',
              kind: 'article_clip',
              title: 'Original Title',
              contentMd: `Body v1 ![a](blob://${sharedBlob}) ![v](media://m1)`,
              folderPath: 'Inbox',
              tags: ['v1'],
              wordCount: 10,
              assetHashes: [sharedBlob],
              mediaManifest: [
                {
                  id: 'm1',
                  kind: 'video',
                  sourceUrl: 'https://cdn.example.org/v.mp4',
                  status: 'remote_only',
                },
              ],
              baseVersion: 0,
            },
            expiringDoc,
          ],
        }),
      });

      // Partial metadata update + partial media backfill do NOT overwrite body
      const metaRes = await jsonEnv<{ ack: SyncPushAck }>(
        await app.request('/v1/sync/documents/doc-keep/metadata', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ folderPath: '研究/精选', tags: ['ai', 'keep'] }),
        }),
      );
      expect(metaRes.ok && metaRes.value.ack.version).toBe(2);

      const mediaRes = await jsonEnv<{ ack: SyncPushAck }>(
        await app.request('/v1/sync/documents/doc-keep/media', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({
            items: [{ mediaId: 'm1', posterBlobHash: posterBlob, durationSec: 95 }],
          }),
        }),
      );
      expect(mediaRes.ok && mediaRes.value.ack.version).toBe(3);

      const staleRemoval = await app.request('/v1/sync/documents/doc-keep/media', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({
          items: [{ mediaId: 'm1', expectedBlobHash: sharedBlob, blobHash: null }],
        }),
      });
      expect(staleRemoval.status).toBe(409);

      // Stale body edit (baseVersion=1) returns VERSION_MISMATCH; forceOverwrite saves 1-version rollback snapshot
      const staleBody = await jsonEnv<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({
            docs: [
              {
                id: 'doc-keep',
                kind: 'article_clip',
                title: 'Draft Title',
                contentMd: 'Forced body v4',
                tags: ['ai', 'keep'],
                wordCount: 14,
                assetHashes: [sharedBlob, posterBlob],
                baseVersion: 1,
              },
            ],
          }),
        }),
      );
      expect(staleBody.ok && staleBody.value.conflicts).toHaveLength(1);

      // The confirmation applies only to the version displayed in the conflict dialog.
      const overwrite = async (baseVersion: number) =>
        jsonEnv<SyncPushResponse>(
          await app.request('/v1/sync/push', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
            body: JSON.stringify({
              docs: [
                {
                  id: 'doc-keep',
                  kind: 'article_clip',
                  title: 'Draft Title',
                  contentMd: 'Forced body v4',
                  tags: ['ai', 'keep'],
                  wordCount: 14,
                  assetHashes: [sharedBlob, posterBlob],
                  baseVersion,
                  forceOverwrite: true,
                },
              ],
            }),
          }),
        );
      const staleConfirmation = await overwrite(1);
      expect(staleConfirmation.ok && staleConfirmation.value.conflicts[0]?.serverDoc.version).toBe(
        3,
      );
      const forced = await overwrite(3);
      expect(forced.ok && forced.value.synced[0]?.version).toBe(4);

      // Rollback restores previous body v1 while preserving folderPath
      const rb = await jsonEnv<{ ack: SyncPushAck }>(
        await app.request('/v1/sync/documents/doc-keep/rollback', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
        }),
      );
      expect(rb.ok && rb.value.ack.version).toBe(5);

      const afterRb = await jsonEnv<SyncPullResponse>(
        await app.request('/v1/sync/pull?cursor=0', {
          headers: { authorization: `Bearer ${token}` },
        }),
      );
      const rolledDoc = afterRb.ok
        ? afterRb.value.docs.find((d) => d.id === 'doc-keep')
        : undefined;
      expect(rolledDoc?.contentMd).toContain('Body v1');
      expect(rolledDoc?.folderPath).toBe('研究/精选');
      expect(rolledDoc?.mediaManifest?.[0]?.posterBlobHash).toBe(posterBlob);

      // Ordinary push & late media backfill must not resurrect deleted documents.
      const deleteExpiringDoc = async (baseVersion: number) => {
        const result = await jsonEnv<SyncPushResponse>(
          await app.request('/v1/sync/push', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
            body: JSON.stringify({ docs: [{ ...expiringDoc, baseVersion, deleted: true }] }),
          }),
        );
        expect(result.ok && result.value.synced[0]?.version).toBe(baseVersion + 1);
      };
      await deleteExpiringDoc(1);

      const resurrectPush = await jsonEnv<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({
            docs: [
              {
                id: 'doc-del',
                kind: 'article_clip',
                title: 'Zombie Edit',
                contentMd: 'should not resurrect',
                tags: [],
                wordCount: 5,
                assetHashes: [],
                baseVersion: 2,
              },
            ],
          }),
        }),
      );
      expect(resurrectPush.ok && resurrectPush.value.rejected[0]?.reason).toBe('DOCUMENT_DELETED');

      const resurrectMedia = await app.request('/v1/sync/documents/doc-del/media', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ items: [{ mediaId: 'm1', status: 'failed' }] }),
      });
      expect(resurrectMedia.status).toBe(409);

      // Explicit restore within 30 days works, then re-delete for expiry purge test
      const restoreOk = await jsonEnv<RestoreDocumentsResponse>(
        await app.request('/v1/sync/restore', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ ids: ['doc-del'] }),
        }),
      );
      expect(restoreOk.ok && restoreOk.value.restored).toHaveLength(1);

      await deleteExpiringDoc(3);

      // Create an active job holding a checkpoint referencing activeCheckpointBlob
      const cpSub = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ url: 'https://example.com/active-cp-job', targetRunner: 'cloud' }),
        }),
      );
      if (!cpSub.ok || cpSub.value.code !== 'ACCEPTED') throw new Error('cp submit failed');
      const cpClaim = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      if (!cpClaim.ok || !cpClaim.value.claimed) throw new Error('cp claim failed');
      await app.request(`/v1/runner/jobs/${cpSub.value.job.id}/checkpoint`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
        body: JSON.stringify({
          leaseId: cpClaim.value.claimed.lease.leaseId,
          checkpoint: {
            jobId: cpSub.value.job.id,
            stepName: 'audio',
            mediaId: 'm1',
            audioBlobKey: activeCheckpointBlob,
          },
        }),
      });

      // Advance clock 31 days -> signed blob URL expired (401), restore rejected, and GC deletes ONLY expiredOnlyBlob!
      advanceMs(31 * 86_400_000);
      expect((await app.request(signedPath)).status).toBe(401);

      const expiredRestore = await jsonEnv<RestoreDocumentsResponse>(
        await app.request('/v1/sync/restore', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ ids: ['doc-del'] }),
        }),
      );
      expect(expiredRestore.ok && expiredRestore.value.notFound).toEqual(['doc-del']);

      const purge = await purgeExpiredRecycleBinAndOrphanBlobs({
        db: pgConn.db,
        blobStorage,
        now: now(),
      });
      expect(purge.purgedDocumentCount).toBe(1);
      expect(purge.purgedBlobCount).toBe(1);
      expect(
        (
          await app.request(`/v1/blobs/${expiredOnlyBlob}`, {
            headers: { authorization: `Bearer ${token}` },
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await app.request(`/v1/blobs/${sharedBlob}`, {
            headers: { authorization: `Bearer ${token}` },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(`/v1/blobs/${activeCheckpointBlob}`, {
            headers: { authorization: `Bearer ${token}` },
          })
        ).status,
      ).toBe(200);
    } finally {
      cleanup();
    }
  });

  it('fails jobs cleanly without creating empty docs when server clipDocument returns no_rule', async () => {
    const { app, cleanup } = await createTestContext();
    try {
      const user = await registerUser(app, 'norule@example.com', 'Phone', 'mobile');
      const sub = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${user.accessToken}`,
          },
          body: JSON.stringify({ url: 'https://empty.example.org/blank' }),
        }),
      );
      if (!sub.ok || sub.value.code !== 'ACCEPTED') throw new Error('submit failed');
      const claim = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      if (!claim.ok || !claim.value.claimed) throw new Error('claim failed');

      const snap = await jsonEnv<SubmitHtmlSnapshotResponse>(
        await app.request(`/v1/runner/jobs/${sub.value.job.id}/snapshot`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({
            leaseId: claim.value.claimed.lease.leaseId,
            snapshot: {
              url: 'https://empty.example.org/blank',
              html: '<html><body></body></html>',
            },
          }),
        }),
      );
      expect(snap.ok && snap.value.outcome).toBe('failed');
      expect(snap.ok && snap.value.job.status).toBe('failed');
      const history = await jobsApi(app, user.accessToken).list();
      expect(history.jobs).toMatchObject([
        {
          id: sub.value.job.id,
          status: 'failed',
          failedStage: 'extracting',
          errorMessage: snap.ok && snap.value.outcome === 'failed' && snap.value.message,
        },
      ]);

      const pull = await jsonEnv<SyncPullResponse>(
        await app.request('/v1/sync/pull?cursor=0', {
          headers: { authorization: `Bearer ${user.accessToken}` },
        }),
      );
      expect(pull.ok && pull.value.docs).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it('supports confirmed overwriteDocId recapture preserving folderPath/tags with 1-version rollback and S3 SigV4 presigned blob URLs', async () => {
    const { app, cleanup } = await createTestContext({
      s3PresignConfig: {
        endpoint: 'https://cos.ap-shanghai.myqcloud.com',
        bucket: 'clipopo-private-123',
        region: 'ap-shanghai',
        accessKeyId: 'AKIDTEST123',
        secretAccessKey: 'SECRETKEY456',
        forcePathStyle: false,
        expiresInSeconds: 300,
      },
    });
    try {
      const user = await registerUser(app, 'recapture@example.com', 'Phone', 'mobile');
      const token = user.accessToken;

      // S3/COS SigV4 presigned download URL for owned blob vs 404 for unowned hash
      const blobHash = await uploadBlob(app, token, 'cos-media-bytes', 'image/png');
      const presignRes = await jsonEnv<BlobDownloadUrlResponse>(
        await app.request(`/v1/blobs/${blobHash}/download-url`, {
          headers: { authorization: `Bearer ${token}` },
        }),
      );
      expect(presignRes.ok).toBe(true);
      if (presignRes.ok) {
        expect(presignRes.value.url).toContain('clipopo-private-123.cos.ap-shanghai.myqcloud.com');
        expect(presignRes.value.url).toContain('X-Amz-Signature=');
        expect(presignRes.value.url).toContain('X-Amz-Expires=300');
      }
      const missingPresign = await app.request(`/v1/blobs/${'e'.repeat(64)}/download-url`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(missingPresign.status).toBe(404);

      // Initial capture
      const sub1 = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({
            url: 'https://blog.example.org/recapture',
            folderPath: '研究/AI',
          }),
        }),
      );
      if (!sub1.ok || sub1.value.code !== 'ACCEPTED') throw new Error('sub1 failed');
      const c1 = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      if (!c1.ok || !c1.value.claimed) throw new Error('c1 failed');
      await app.request(`/v1/runner/jobs/${sub1.value.job.id}/snapshot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
        body: JSON.stringify({
          leaseId: c1.value.claimed.lease.leaseId,
          snapshot: {
            url: 'https://blog.example.org/recapture',
            html: '<html><head><title>Version One</title></head><body><article><p>Initial article content version one with enough words to extract cleanly.</p></article></body></html>',
          },
        }),
      });
      const done1 = await jsonEnv<{ job: ClipJobDto }>(
        await app.request(`/v1/runner/jobs/${sub1.value.job.id}/complete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({ leaseId: c1.value.claimed.lease.leaseId }),
        }),
      );
      if (!done1.ok || done1.value.job.status !== 'completed') throw new Error('done1 failed');
      const docId = done1.value.job.docId;

      // User adds tags via partial metadata mutation
      await app.request(`/v1/sync/documents/${docId}/metadata`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ tags: ['pinned'] }),
      });

      // Confirmed recapture with overwriteDocId bypasses DUPLICATE_BOOKMARK, preserves folderPath & tags, and saves rollback snapshot
      const sub2 = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({
            url: 'https://blog.example.org/recapture',
            overwriteDocId: docId,
            folderPath: '新建时默认的目录',
          }),
        }),
      );
      expect(sub2.ok && sub2.value.code).toBe('ACCEPTED');
      if (!sub2.ok || sub2.value.code !== 'ACCEPTED') return;

      const c2 = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({ pools: ['article'] }),
        }),
      );
      if (!c2.ok || !c2.value.claimed) throw new Error('c2 failed');
      await app.request(`/v1/runner/jobs/${sub2.value.job.id}/snapshot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
        body: JSON.stringify({
          leaseId: c2.value.claimed.lease.leaseId,
          snapshot: {
            url: 'https://blog.example.org/recapture',
            html: '<html><head><title>Version Two</title></head><body><article><p>Updated recaptured article content version two with fresh details.</p></article></body></html>',
          },
        }),
      });
      const done2 = await jsonEnv<{ job: ClipJobDto }>(
        await app.request(`/v1/runner/jobs/${sub2.value.job.id}/complete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${RUNNER_TOKEN}` },
          body: JSON.stringify({ leaseId: c2.value.claimed.lease.leaseId }),
        }),
      );
      expect(done2.ok && done2.value.job.status === 'completed' && done2.value.job.docId).toBe(
        docId,
      );

      const pullAfter = await jsonEnv<SyncPullResponse>(
        await app.request('/v1/sync/pull?cursor=0', {
          headers: { authorization: `Bearer ${token}` },
        }),
      );
      const updatedDoc = pullAfter.ok ? pullAfter.value.docs[0] : undefined;
      expect(updatedDoc?.title).toBe('Version Two');
      expect(updatedDoc?.folderPath).toBe('研究/AI');
      expect(updatedDoc?.tags).toEqual(['pinned']);
      expect(updatedDoc?.hasPreviousSnapshot).toBe(true);

      // Rollback restores Version One body while keeping folderPath & tags
      const rb = await app.request(`/v1/sync/documents/${docId}/rollback`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(rb.status).toBe(200);
      const pullRollback = await jsonEnv<SyncPullResponse>(
        await app.request('/v1/sync/pull?cursor=0', {
          headers: { authorization: `Bearer ${token}` },
        }),
      );
      expect(pullRollback.ok && pullRollback.value.docs[0]?.title).toBe('Version One');
      expect(pullRollback.ok && pullRollback.value.docs[0]?.folderPath).toBe('研究/AI');
      expect(pullRollback.ok && pullRollback.value.docs[0]?.tags).toEqual(['pinned']);
    } finally {
      cleanup();
    }
  });

  it('7. CloudRunner fetches site-specs, uploads lease-verified blobs for offline user, and rejects stale lease blob uploads', async () => {
    const { app, cleanup } = await createTestContext();
    try {
      const mobile = await registerUser(app, 'cloud-e2e@example.com', 'iPhone 16', 'mobile');

      // CloudRunner fetches live site specs with runner token
      const specsRes = await app.request('/v1/runner/jobs/site-specs', {
        headers: { authorization: `Bearer ${RUNNER_TOKEN}` },
      });
      expect(specsRes.status).toBe(200);
      const specsEnv = await jsonEnv<{ count: number; specs: unknown[] }>(specsRes);
      expect(specsEnv.ok && specsEnv.value.count > 0).toBe(true);

      // Mobile submits a public article while no desktop is online
      const sub = await jsonEnv<SubmitClipJobResult>(
        await app.request('/v1/clip-jobs', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mobile.accessToken}`,
          },
          body: JSON.stringify({
            url: 'https://blog.example.org/cloud-blob-post',
            targetRunner: 'auto',
          }),
        }),
      );
      expect(sub.ok && sub.value.code).toBe('ACCEPTED');
      if (!sub.ok || sub.value.code !== 'ACCEPTED') return;
      const jobId = sub.value.job.id;

      const claimed = await jsonEnv<ClaimClipJobResponse>(
        await app.request('/v1/runner/jobs/claim', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${RUNNER_TOKEN}`,
            'x-runner-owner': 'cloud:worker-1',
          },
          body: JSON.stringify({ pools: ['article'], ownerId: 'cloud:worker-1' }),
        }),
      );
      expect(claimed.ok && claimed.value.claimed?.job.id).toBe(jobId);
      if (!claimed.ok || !claimed.value.claimed) return;
      const leaseId = claimed.value.claimed.lease.leaseId;

      const snapRes = await jsonEnv<SubmitHtmlSnapshotResponse>(
        await app.request(`/v1/runner/jobs/${jobId}/snapshot`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${RUNNER_TOKEN}`,
            'x-runner-owner': 'cloud:worker-1',
          },
          body: JSON.stringify({
            leaseId,
            snapshot: {
              url: 'https://blog.example.org/cloud-blob-post',
              html: '<html><head><title>Cloud Blob Post</title></head><body><article><p>CloudRunner fetched this article while desktop was offline with an illustration.</p><img src="https://cdn.example.org/cloud-pic.png" alt="pic" /></article></body></html>',
            },
          }),
        }),
      );
      expect(snapRes.ok && snapRes.value.outcome).toBe('cleaned');
      if (!snapRes.ok || snapRes.value.outcome !== 'cleaned') return;
      const imgAsset = snapRes.value.mediaWorkList.find((m) => m.kind === 'image');
      expect(imgAsset).toBeDefined();

      const imgBytes = new TextEncoder().encode('cloud-runner-png-bytes');
      const imgHash = createHash('sha256').update(imgBytes).digest('hex');

      // Wrong/stale leaseId cannot check or upload blobs into user storage
      const badLeaseUpload = await app.request(`/v1/runner/jobs/${jobId}/blobs/${imgHash}`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${RUNNER_TOKEN}`,
          'x-runner-owner': 'cloud:worker-1',
          'x-lease-id': 'wrong-lease-id',
          'content-type': 'image/png',
        },
        body: imgBytes,
      });
      expect(badLeaseUpload.status).toBe(409);

      // Active lease checks & uploads blob into job owner's storage
      const checkRes = await app.request(`/v1/runner/jobs/${jobId}/blobs/check`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${RUNNER_TOKEN}`,
          'x-runner-owner': 'cloud:worker-1',
          'x-lease-id': leaseId,
        },
        body: JSON.stringify({ hashes: [imgHash] }),
      });
      expect(checkRes.status).toBe(200);
      const checkEnv = await jsonEnv<{ existing: string[]; missing: string[] }>(checkRes);
      expect(checkEnv.ok && checkEnv.value.missing).toEqual([imgHash]);

      const putRes = await app.request(`/v1/runner/jobs/${jobId}/blobs/${imgHash}`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${RUNNER_TOKEN}`,
          'x-runner-owner': 'cloud:worker-1',
          'x-lease-id': leaseId,
          'content-type': 'image/png',
        },
        body: imgBytes,
      });
      expect(putRes.status).toBe(200);

      const done = await jsonEnv<{ job: ClipJobDto }>(
        await app.request(`/v1/runner/jobs/${jobId}/complete`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${RUNNER_TOKEN}`,
            'x-runner-owner': 'cloud:worker-1',
          },
          body: JSON.stringify({
            leaseId,
            mediaUpdates: [{ mediaId: imgAsset!.id, blobHash: imgHash, status: 'local' }],
          }),
        }),
      );
      expect(done.ok && done.value.job.status).toBe('completed');

      // Mobile user pulls document and downloads the image via signed download URL
      const pull = await jsonEnv<SyncPullResponse>(
        await app.request('/v1/sync/pull?cursor=0', {
          headers: { authorization: `Bearer ${mobile.accessToken}` },
        }),
      );
      expect(pull.ok && pull.value.docs[0]?.contentMd).toContain(`blob://${imgHash}`);

      const dlUrlEnv = await jsonEnv<BlobDownloadUrlResponse>(
        await app.request(`/v1/blobs/${imgHash}/download-url`, {
          headers: { authorization: `Bearer ${mobile.accessToken}` },
        }),
      );
      expect(dlUrlEnv.ok).toBe(true);
      if (!dlUrlEnv.ok) return;
      const dlRes = await app.request(new URL(dlUrlEnv.value.url).pathname);
      expect(dlRes.status).toBe(200);
      expect(await dlRes.text()).toBe('cloud-runner-png-bytes');
    } finally {
      cleanup();
    }
  });
});
