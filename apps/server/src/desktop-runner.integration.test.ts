import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import {
  AuthSessionResponseSchema,
  ClaimClipJobResponseSchema,
  ClipJobDtoSchema,
  ListClipJobsResponseSchema,
  SubmitClipJobResultSchema,
  SyncPullResponseSchema,
} from '@clipopo/shared';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createSiteSpecRegistry } from './clip/site-spec-registry.js';
import { createPgDb, type PgDbConnection } from './db/client.js';
import { loadDotEnvFiles, loadTestDatabaseUrl } from './env.js';
import { createServerApp, type ServerApp } from './http.js';
import { createPgRepositories } from './repositories/pg-repositories.js';
import { LocalCloudBlobStorage } from './storage/local-blob-storage.js';
import { resetTestDatabase } from './test/test-db.js';

let clock = Date.now();
let conn: PgDbConnection;
let app: ServerApp;
let registry: Awaited<ReturnType<typeof createSiteSpecRegistry>>;
const logger = {
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  child() {
    return this;
  },
};
const account = { email: 'runner@example.org', password: randomUUID() };
beforeAll(async () => {
  loadDotEnvFiles();
  conn = createPgDb(loadTestDatabaseUrl());
  registry = await createSiteSpecRegistry(logger);
  app = createServerApp(logger, {
    jwtSecret: randomUUID(),
    repos: createPgRepositories(conn.db),
    siteSpecRegistry: registry,
    blobStorage: new LocalCloudBlobStorage(tmpdir()),
    clock: () => new Date(clock),
  });
});
beforeEach(async () => {
  await resetTestDatabase(conn.db);
});
afterAll(async () => {
  registry.close();
  await conn.close();
});

async function value(response: Response) {
  return z
    .object({ ok: z.literal(true), value: z.object({}).catchall(z.unknown()) })
    .parse(await response.json()).value;
}

async function device(name: string, platform = 'desktop_mac', deviceId?: string) {
  const signIn = await app.request('/v1/auth/' + (name === 'primary' ? 'register' : 'login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...account, deviceName: name, platform, deviceId }),
  });
  const session = AuthSessionResponseSchema.parse(await value(signIn));
  const call = (path: string, body?: object, method = body ? 'POST' : 'GET') =>
    app.request('/v1/' + path, {
      method,
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + session.accessToken,
      },
    });
  const claim = async (path = 'runner/jobs/claim') => {
    const response = await call(path, {});
    return ClaimClipJobResponseSchema.parse(await value(response)).claimed;
  };
  return {
    call,
    claim,
    id: session.device.id,
    name: session.device.name,
    async submit(targetDeviceId?: string) {
      const response = await call('clip-jobs', {
        url: 'https://example.org/' + randomUUID(),
        targetDeviceId,
        targetRunner: targetDeviceId ? 'desktop' : 'auto',
      });
      const result = SubmitClipJobResultSchema.parse(await value(response));
      if (result.code !== 'ACCEPTED') throw Error('Job not accepted');
      return result.job.id;
    },
    async job(id: string) {
      return ClipJobDtoSchema.parse((await value(await call('clip-jobs/' + id))).job);
    },
  };
}

it('keeps a desktop alias when another device signs in again with its old name', async () => {
  const main = await device('primary');
  const backup = await device('backup');
  expect((await main.call('devices/' + backup.id, { name: '旅行电脑' }, 'PATCH')).status).toBe(200);
  const signedIn = await device('backup', 'desktop_mac', backup.id);
  expect(signedIn).toMatchObject({ id: backup.id, name: '旅行电脑' });
});

it('relays a failed desktop attempt immediately and excludes mobile and disabled runners', async () => {
  const main = await device('primary');
  const backup = await device('backup');
  const phone = await device('phone', 'mobile');
  const id = await phone.submit();
  expect((await phone.call('runner/jobs/claim', {})).status).toBe(403);
  const first = await main.claim();
  expect(first?.job.id).toBe(id);
  const failure = await main.call('runner/jobs/' + id + '/fail', {
    leaseId: first?.lease.leaseId,
    errorCode: 'INTERNAL_ERROR',
    failedStage: 'loading',
  });
  expect(failure.status).toBe(200);
  expect((await phone.job(id)).status).toBe('queued');
  expect(await main.claim()).toBeNull();
  expect((await backup.claim())?.job.id).toBe(id);
  const pinned = await phone.submit(main.id);
  expect((await phone.call('devices/' + main.id, { runnerEnabled: false }, 'PATCH')).status).toBe(
    200,
  );
  expect(await main.claim()).toBeNull();
  expect(await backup.claim()).toBeNull();
  expect((await phone.call('devices/' + main.id, undefined, 'DELETE')).status).toBe(200);
  expect(await phone.job(pinned)).toMatchObject({ status: 'failed', errorCode: 'NOT_FOUND' });
  const fresh = await device('reconnected', 'desktop_mac', main.id);
  expect(fresh.id).not.toBe(main.id);
  expect((await main.call('devices/heartbeat', {})).status).toBe(401);
});

it('bounds human verification to the requesting desktop and restores quiet waiting on expiry and removal', async () => {
  const main = await device('primary');
  const phone = await device('phone', 'mobile');
  const id = await phone.submit(main.id);
  const first = await main.claim();
  const route = 'runner/jobs/' + id;
  const take = 'clip-jobs/' + id + '/takeover';
  const gated = await main.call(route + '/gate', {
    leaseId: first?.lease.leaseId,
    gateReason: 'challenge',
    title: 'Private page',
  });
  expect(gated.status).toBe(200);
  const stub = await phone.job(id);
  expect(stub.status).toBe('waiting_human');
  expect(stub.docId).toBeTruthy();
  expect((await phone.call(take, { deviceId: main.id })).status).toBe(403);
  expect((await phone.call(take, {})).status).toBe(400);
  const lease = (await main.claim(take))?.lease;
  expect(lease?.ownerId).toBe('device:' + main.id);
  expect((await main.call(route + '/renew', { leaseId: lease?.leaseId })).status).toBe(409);
  clock += 600_001;
  expect(await phone.job(id)).toMatchObject({ status: 'waiting_human', docId: stub.docId });
  expect((await main.call(route + '/complete', { leaseId: lease?.leaseId })).status).toBe(409);
  expect((await main.claim(take))?.lease.leaseId).not.toBe(lease?.leaseId);
  const removed = await phone.call('devices/' + main.id, undefined, 'DELETE');
  expect((await value(removed)).releasedLeases).toBe(1);
  expect(await phone.job(id)).toMatchObject({ status: 'waiting_human', docId: stub.docId });
});

async function gatedArticle() {
  const main = await device('primary');
  const phone = await device('phone', 'mobile');
  const id = await phone.submit(main.id);
  const first = await main.claim();
  const route = 'runner/jobs/' + id;
  await value(
    await main.call(route + '/gate', { leaseId: first?.lease.leaseId, gateReason: 'challenge' }),
  );
  const stub = await phone.job(id);
  if (!stub.docId || stub.status !== 'waiting_human') throw Error('Expected a restricted article');
  const { docId, url } = stub;
  const post = async (options: object) => {
    const response = await main.call('clip-jobs', { url, ...options });
    const result = SubmitClipJobResultSchema.parse(await value(response));
    if (result.code !== 'ACCEPTED') throw Error('Job not accepted');
    return result.job;
  };
  const pull = async () =>
    SyncPullResponseSchema.parse(await value(await phone.call('sync/pull'))).docs;
  const finish = async (leaseId: string, jobId = id) => {
    const path = 'runner/jobs/' + jobId;
    const html =
      '<article><h1>Article</h1><p>' + 'Actual article content. '.repeat(25) + '</p></article>';
    const snapshot = await value(
      await main.call(path + '/snapshot', { leaseId, snapshot: { url, html } }),
    );
    expect(snapshot.outcome).toBe('cleaned');
    await value(await main.call(path + '/complete', { leaseId }));
    return phone.job(jobId);
  };
  return {
    main,
    phone,
    id,
    docId,
    url,
    stub,
    post,
    pull,
    finish,
    take: 'clip-jobs/' + id + '/takeover',
  };
}

it('reuses a restricted article before and during verification without changing its lease or document', async () => {
  const { main, phone, id, docId, url, stub, post, pull, finish, take } = await gatedArticle();
  const overwrite = {
    url: url + '?utm_source=retry',
    overwriteDocId: docId,
    targetRunner: 'desktop',
    targetDeviceId: main.id,
  };
  expect(await post(overwrite)).toEqual(stub);
  const [before] = await pull();
  expect(before).toMatchObject({ id: docId, version: 1, clipRule: 'restricted_stub' });
  expect(before?.contentMd).toContain('继续采集');
  const claimed = await main.claim(take);
  if (!claimed) throw Error('Expected verification lease');
  expect(await post({ overwriteDocId: docId, targetRunner: 'cloud' })).toEqual(claimed.job);
  expect(await pull()).toEqual([before]);
  expect(await main.claim()).toBeNull();
  expect(await finish(claimed.lease.leaseId)).toMatchObject({ id, docId, status: 'completed' });
  const docs = await pull();
  expect(docs).toMatchObject([{ id: docId, version: 2 }]);
  expect(docs[0]?.contentMd).toContain('Actual article content');
  expect(
    ListClipJobsResponseSchema.parse(await value(await phone.call('clip-jobs'))).jobs,
  ).toHaveLength(1);
  expect((await post(overwrite)).id).not.toBe(id);
});

it('keeps copies separate from restricted articles and refuses to replace a stub from another URL', async () => {
  const { main, docId, id, post, stub } = await gatedArticle();
  const wrong = await main.call('clip-jobs', {
    url: 'https://example.org/other',
    overwriteDocId: docId,
  });
  expect(wrong.status).toBe(400);
  const copy = await post({ saveAsNew: true });
  expect(copy.id).not.toBe(id);
  expect(copy.docId).toBeNull();
  expect(await post({ saveAsNew: true })).toEqual(copy);
  expect(await post({ overwriteDocId: docId })).toEqual(stub);
  await value(await main.call('clip-jobs/' + id + '/cancel', {}));
  const replacement = await post({ overwriteDocId: docId });
  expect(replacement.id).not.toBe(id);
  expect(replacement.id).not.toBe(copy.id);
  expect(replacement.docId).toBe(docId);
  expect(replacement.overwriteDocId).toBeUndefined();
  expect(await post({ overwriteDocId: docId })).toEqual(replacement);
});

it('retains the folder and tags when a canceled article is retried in its own stub', async () => {
  const { main, phone, id, docId, post, finish, pull } = await gatedArticle();
  await value(await main.call('clip-jobs/' + id + '/cancel', {}));
  const retry = await post({ overwriteDocId: docId, targetDeviceId: main.id });
  expect(await post({})).toEqual(retry);
  const claimed = await main.claim();
  if (!claimed) throw Error('Expected retry lease');
  const metadata = { folderPath: 'Articles', tags: ['reading'] };
  await value(await phone.call('sync/documents/' + docId + '/metadata', metadata, 'PATCH'));
  expect(await finish(claimed.lease.leaseId, retry.id)).toMatchObject({
    docId,
    status: 'completed',
  });
  expect(await pull()).toMatchObject([{ id: docId, version: 3, ...metadata }]);
});

it.each(['verification', 'retry'])('does not let a late %s replace saved content', async (mode) => {
  const { main, phone, id, docId, url, finish, take, post, pull } = await gatedArticle();
  if (mode === 'retry') {
    await value(await main.call('clip-jobs/' + id + '/cancel', {}));
    await post({ overwriteDocId: docId, targetDeviceId: main.id });
  }
  const claimed = await main.claim(mode === 'retry' ? undefined : take);
  if (!claimed) throw Error('Expected verification lease');
  const contentMd = 'Previously saved text';
  const document = {
    id: docId,
    kind: 'article_clip',
    title: 'Saved',
    sourceUrl: url,
    clipRule: 'restricted_stub',
    contentMd,
    tags: [],
    assetHashes: [],
    wordCount: contentMd.length,
    baseVersion: 1,
    deleted: false,
  };
  await value(await phone.call('sync/push', { docs: [document] }));
  expect(await finish(claimed.lease.leaseId, claimed.job.id)).toMatchObject({
    status: 'failed',
    errorCode: 'CONFLICT',
    failedStage: 'committing',
  });
  expect(await pull()).toMatchObject([{ id: docId, contentMd, version: 2 }]);
});
