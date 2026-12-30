import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { AuthSessionResponse } from '@clipopo/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSiteSpecRegistry } from './clip/site-spec-registry.js';
import { createPgDb, type PgDbConnection } from './db/client.js';
import { clipJobs, mobilePushQueue, mobilePushSubscriptions } from './db/schema.js';
import { loadDotEnvFiles, loadTestDatabaseUrl } from './env.js';
import { createServerApp, type ServerApp } from './http.js';
import { dispatchMobilePush } from './jobs/mobile-push.js';
import { createPgRepositories } from './repositories/pg-repositories.js';
import { LocalCloudBlobStorage } from './storage/local-blob-storage.js';
import { resetTestDatabase } from './test/test-db.js';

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
const path = '/v1/devices/mobile-push';
const token = 'ExpoPushToken[mobile_unittest]';
const enable = { enabled: true, token };

beforeAll(async () => {
  loadDotEnvFiles();
  conn = createPgDb(loadTestDatabaseUrl());
  registry = await createSiteSpecRegistry(logger);
  app = createServerApp(logger, {
    jwtSecret: randomUUID(),
    repos: createPgRepositories(conn.db),
    siteSpecRegistry: registry,
    blobStorage: new LocalCloudBlobStorage(tmpdir()),
  });
});
beforeEach(async () => {
  vi.clearAllMocks();
  await resetTestDatabase(conn.db);
});
afterAll(async () => {
  registry.close();
  await conn.close();
});

async function device(platform = 'mobile') {
  const res = await app.request('/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: randomUUID() + '@example.org',
      password: randomUUID(),
      deviceName: 'phone',
      platform,
    }),
  });
  const { value } = (await res.json()) as { value: AuthSessionResponse };
  const headers = {
    Authorization: 'Bearer ' + value.accessToken,
    'Content-Type': 'application/json',
  };
  const set = (input: unknown) =>
    app.request(path, { method: 'PUT', headers, body: JSON.stringify(input) });
  const get = () => app.request(path, { headers });
  const job = async () => {
    const id = randomUUID();
    await conn.db.insert(clipJobs).values({
      id,
      userId: value.user.id,
      url: 'https://private.example/article',
      canonicalUrl: 'https://private.example/article',
      pool: 'article',
      customInstruction: 'private note',
    });
    return {
      id,
      change: (status: string) =>
        conn.db.update(clipJobs).set({ status }).where(eq(clipJobs.id, id)),
    };
  };
  return {
    set,
    get,
    job,
    revoke: () => app.request('/v1/devices/' + value.device.id, { headers, method: 'DELETE' }),
  };
}

describe('authorized mobile task notifications', () => {
  it('scopes registration to the authenticated mobile device and never returns tokens', async () => {
    const owner = await device();
    const second = await device();
    expect((await app.request(path)).status).toBe(401);
    expect((await (await device('desktop_mac')).set(enable)).status).toBe(400);
    expect((await owner.set({ ...enable, deviceId: 'other' })).status).toBe(400);
    expect((await owner.set({ ...enable, token: 'invalid' })).status).toBe(400);
    expect((await owner.set(enable)).status).toBe(200);
    expect((await owner.set(enable)).status).toBe(200);
    expect((await second.set(enable)).status).toBe(409);
    expect(await (await owner.get()).json()).toMatchObject({ value: { enabled: true } });
    expect(await (await owner.get()).text()).not.toContain(token);
    expect(await (await second.get()).json()).toMatchObject({ value: { enabled: false } });
    expect((await owner.set({ enabled: false })).status).toBe(200);
    expect((await second.set(enable)).status).toBe(200);
  });

  it('sends only the latest committed status and job ID, once across concurrent dispatchers', async () => {
    const owner = await device();
    await owner.set(enable);
    const other = await device();
    await (await other.job()).change('completed');
    const job = await owner.job();
    await job.change('waiting_human');
    await job.change('leased');
    expect(await conn.db.select().from(mobilePushQueue)).toEqual([]);
    await job.change('completed');
    await job.change('completed');
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: [{ status: 'ok', id: 'receipt' }] }));
    await Promise.all([1, 2].map(() => dispatchMobilePush(conn.db, logger, undefined, send)));
    expect(send).toHaveBeenCalledTimes(1);
    const [url, options] = send.mock.calls[0]!;
    expect(url).toBe('https://exp.host/--/api/v2/push/send');
    if (typeof options?.body !== 'string') throw new Error('expected JSON request');
    expect(JSON.parse(options.body)).toEqual([
      {
        to: token,
        title: 'Clipopo',
        body: '剪藏已完成',
        ttl: 3600,
        channelId: 'clip-jobs',
        data: { jobId: job.id, status: 'completed' },
      },
    ]);
    await conn.db.update(mobilePushQueue).set({ dueAt: sql`now()` });
    send.mockResolvedValueOnce(
      Response.json({
        data: { receipt: { status: 'error', details: { error: 'DeviceNotRegistered' } } },
      }),
    );
    await dispatchMobilePush(conn.db, logger, undefined, send);
    expect(send.mock.lastCall?.[0]).toContain('getReceipts');
    expect(await conn.db.select().from(mobilePushSubscriptions)).toHaveLength(0);
  });

  it('drops pending messages on logout, expiry and device removal', async () => {
    const owner = await device();
    const job = await owner.job();
    await owner.set(enable);
    await job.change('failed');
    expect(await conn.db.select().from(mobilePushQueue)).toHaveLength(1);
    await owner.set({ enabled: false });
    expect(await conn.db.select().from(mobilePushQueue)).toHaveLength(0);
    await owner.set(enable);
    await job.change('waiting_human');
    await conn.db.update(mobilePushSubscriptions).set({ expiresAt: new Date(0) });
    const send = vi.fn<typeof fetch>();
    await dispatchMobilePush(conn.db, logger, undefined, send);
    expect(send).not.toHaveBeenCalled();
    await owner.set(enable);
    await job.change('completed');
    expect((await owner.revoke()).status).toBe(200);
    expect((await owner.get()).status).toBe(401);
    expect(await conn.db.select().from(mobilePushQueue)).toHaveLength(0);
  });

  it('does not log provider secrets or change a committed job on submission error', async () => {
    const phone = await device();
    await phone.set(enable);
    const job = await phone.job();
    await job.change('waiting_human');
    const send = vi.fn<typeof fetch>().mockRejectedValue(new Error(token));
    await dispatchMobilePush(conn.db, logger, undefined, send);
    expect(logger.error).toHaveBeenCalledWith('Expo push submission unconfirmed', {
      count: 1,
      reason: 'network error',
    });
    await job.change('failed');
    send.mockResolvedValueOnce(new Response(token, { status: 401 }));
    await dispatchMobilePush(conn.db, logger, undefined, send);
    expect(logger.error).toHaveBeenLastCalledWith('Expo push submission unconfirmed', {
      count: 1,
      reason: 'HTTP 401',
    });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(token);
    expect(await conn.db.select({ status: clipJobs.status }).from(clipJobs)).toEqual([
      { status: 'failed' },
    ]);
  });
});
