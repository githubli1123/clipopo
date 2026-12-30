import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import {
  AuthSessionResponseSchema,
  ClaimClipJobResponseSchema,
  ClipJobDtoSchema,
  SubmitClipJobResultSchema,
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
