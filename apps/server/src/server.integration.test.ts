import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import {
  SiteSpecsResponseSchema,
  type AuthSessionResponse,
  type BlobCheckResponse,
  type CleanResult,
  type ResultEnvelope,
  type SiteSpecsResponse,
  type SyncPullResponse,
  type SyncPushResponse,
} from '@clipopo/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSiteSpecRegistry } from './clip/site-spec-registry.js';
import { createPgDb, type PgDbConnection } from './db/client.js';
import { loadDotEnvFiles, loadTestDatabaseUrl } from './env.js';
import { createServerApp, type ServerApp, type ServerAppDeps } from './http.js';
import { createPgRepositories } from './repositories/pg-repositories.js';
import { LocalCloudBlobStorage } from './storage/local-blob-storage.js';
import { resetTestDatabase } from './test/test-db.js';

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
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

afterAll(async () => {
  await pgConn.close();
});

async function createTestApp(
  overrides?: Partial<
    Pick<
      ServerAppDeps,
      | 'authRateLimit'
      | 'cors'
      | 'checkDatabaseReady'
      | 'trustProxy'
      | 'allowRegistration'
      | 'registrationInviteCode'
    >
  >,
): Promise<{ app: ServerApp; cleanup: () => void }> {
  const blobDir = await mkdtemp(join(tmpdir(), 'clipopo-server-test-'));
  tempDirs.push(blobDir);
  const logger = createNoopLogger();
  const siteSpecRegistry = await createSiteSpecRegistry(logger);
  const app = createServerApp(logger, {
    jwtSecret: 'test-jwt-secret-key-at-least-32-chars',
    repos: createPgRepositories(pgConn.db),
    blobStorage: new LocalCloudBlobStorage(blobDir),
    siteSpecRegistry,
    checkDatabaseReady: () => pgConn.ping(),
    ...overrides,
  });
  return { app, cleanup: () => siteSpecRegistry.close() };
}

async function jsonEnvelope<T>(res: Response): Promise<ResultEnvelope<T>> {
  return (await res.json()) as ResultEnvelope<T>;
}

describe('@clipopo/server v1 integration', () => {
  it('supports registration, duplicate conflict, multi-device login, and /v1/auth/me', async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const unauth = await app.request('/v1/auth/me');
      expect(unauth.status).toBe(401);

      const regRes = await app.request('/v1/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'Alice@Example.com',
          password: 'password123',
          deviceName: 'Alice Desktop',
          platform: 'desktop_win',
        }),
      });
      expect(regRes.status).toBe(201);
      const regEnv = await jsonEnvelope<AuthSessionResponse>(regRes);
      expect(regEnv.ok).toBe(true);
      if (!regEnv.ok) {
        return;
      }
      expect(regEnv.value.user.email).toBe('alice@example.com');

      const dupRes = await app.request('/v1/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'alice@example.com',
          password: 'password123',
          deviceName: 'Another',
          platform: 'desktop_mac',
        }),
      });
      expect(dupRes.status).toBe(409);

      const badLogin = await app.request('/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'alice@example.com',
          password: 'wrong-password',
          deviceName: 'Device B',
          platform: 'desktop_mac',
        }),
      });
      expect(badLogin.status).toBe(401);

      const loginB = await app.request('/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'alice@example.com',
          password: 'password123',
          deviceName: 'Device B',
          platform: 'desktop_mac',
        }),
      });
      expect(loginB.status).toBe(200);
      const loginBEnv = await jsonEnvelope<AuthSessionResponse>(loginB);
      expect(loginBEnv.ok).toBe(true);
      if (!loginBEnv.ok) {
        return;
      }

      const meRes = await app.request('/v1/auth/me', {
        headers: { authorization: `Bearer ${loginBEnv.value.accessToken}` },
      });
      expect(meRes.status).toBe(200);
      const meEnv = await jsonEnvelope<{ user: { email: string }; deviceId: string }>(meRes);
      expect(meEnv.ok).toBe(true);
      if (meEnv.ok) {
        expect(meEnv.value.user.email).toBe('alice@example.com');
        expect(meEnv.value.deviceId).toBe(loginBEnv.value.device.id);
      }
    } finally {
      cleanup();
    }
  });

  it('cleans DOM via /v1/clean and returns site specs via /v1/clip/site-specs', async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const regRes = await app.request('/v1/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'clipper@example.com',
          password: 'password123',
          deviceName: 'Win',
          platform: 'desktop_win',
        }),
      });
      const regEnv = await jsonEnvelope<AuthSessionResponse>(regRes);
      if (!regEnv.ok) {
        throw new Error('register failed');
      }
      const token = regEnv.value.accessToken;

      const specsRes = await app.request('/v1/clip/site-specs', {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(specsRes.status).toBe(200);
      const specsEnv = await jsonEnvelope<SiteSpecsResponse>(specsRes);
      expect(specsEnv.ok).toBe(true);
      if (specsEnv.ok) {
        const parsedSpecs = SiteSpecsResponseSchema.parse(specsEnv.value);
        expect(parsedSpecs.count).toBeGreaterThanOrEqual(10);
        expect(parsedSpecs.specs.some((s) => s.id === 'xiaohongshu')).toBe(true);
      }

      const cleanRes = await app.request('/v1/clean', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          url: 'https://mp.weixin.qq.com/s/demo',
          html: `<html><head><title>微信文章</title></head><body><div id="js_content"><p>正文内容</p><img data-src="https://mmbiz.qpic.cn/demo.png" /></div></body></html>`,
        }),
      });
      expect(cleanRes.status).toBe(200);
      const cleanEnv = await jsonEnvelope<CleanResult>(cleanRes);
      expect(cleanEnv.ok).toBe(true);
      if (cleanEnv.ok && cleanEnv.value.status === 'ok') {
        expect(cleanEnv.value.rule).toBe('weixin');
        expect(cleanEnv.value.media).toMatchObject([
          { kind: 'image', sourceUrl: 'https://mmbiz.qpic.cn/demo.png' },
        ]);
      }

      const badUrlRes = await app.request('/v1/clean', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          url: 'not-a-url',
          html: '<p>x</p>',
        }),
      });
      expect(badUrlRes.status).toBe(400);
    } finally {
      cleanup();
    }
  });

  it('deduplicates, verifies sha256, isolates per user, and downloads CAS blobs', async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const regA = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'usera@example.com',
            password: 'password123',
            deviceName: 'DevA',
            platform: 'desktop_win',
          }),
        }),
      );
      const regB = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'userb@example.com',
            password: 'password123',
            deviceName: 'DevB',
            platform: 'desktop_mac',
          }),
        }),
      );
      if (!regA.ok || !regB.ok) {
        throw new Error('register failed');
      }

      const tokenA = regA.value.accessToken;
      const tokenB = regB.value.accessToken;
      const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const hash = createHash('sha256').update(bytes).digest('hex');

      const check1 = await jsonEnvelope<BlobCheckResponse>(
        await app.request('/v1/blobs/check', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({ hashes: [hash] }),
        }),
      );
      expect(check1.ok && check1.value).toEqual({ existing: [], missing: [hash] });

      const mismatchRes = await app.request(`/v1/blobs/${'f'.repeat(64)}`, {
        method: 'PUT',
        headers: {
          'content-type': 'image/png',
          authorization: `Bearer ${tokenA}`,
        },
        body: bytes,
      });
      expect(mismatchRes.status).toBe(400);

      const uploadRes = await app.request(`/v1/blobs/${hash}`, {
        method: 'PUT',
        headers: {
          'content-type': 'image/png',
          authorization: `Bearer ${tokenA}`,
        },
        body: bytes,
      });
      expect(uploadRes.status).toBe(200);

      const check2 = await jsonEnvelope<BlobCheckResponse>(
        await app.request('/v1/blobs/check', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({ hashes: [hash] }),
        }),
      );
      expect(check2.ok && check2.value).toEqual({ existing: [hash], missing: [] });

      const loginA2 = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'usera@example.com',
            password: 'password123',
            deviceName: 'DevA2',
            platform: 'desktop_win',
          }),
        }),
      );
      if (!loginA2.ok) {
        throw new Error('second device login failed');
      }

      const getARes = await app.request(`/v1/blobs/${hash}`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(getARes.status).toBe(200);
      expect(getARes.headers.get('content-type')).toBe('image/png');
      const fetchedBytes = new Uint8Array(await getARes.arrayBuffer());
      expect(Array.from(fetchedBytes)).toEqual(Array.from(bytes));

      const getA2Res = await app.request(`/v1/blobs/${hash}`, {
        headers: { authorization: `Bearer ${loginA2.value.accessToken}` },
      });
      expect(getA2Res.status).toBe(200);
      expect(Array.from(new Uint8Array(await getA2Res.arrayBuffer()))).toEqual(Array.from(bytes));

      const getBRes = await app.request(`/v1/blobs/${hash}`, {
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect(getBRes.status).toBe(404);
    } finally {
      cleanup();
    }
  });

  it('handles multi-device push, incremental pull, version conflicts, and local_only revoke', async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const regA = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'sync@example.com',
            password: 'password123',
            deviceName: 'DevA',
            platform: 'desktop_win',
          }),
        }),
      );
      const loginB = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'sync@example.com',
            password: 'password123',
            deviceName: 'DevB',
            platform: 'desktop_mac',
          }),
        }),
      );
      if (!regA.ok || !loginB.ok) {
        throw new Error('auth failed');
      }

      const tokenA = regA.value.accessToken;
      const devA = regA.value.device.id;
      const tokenB = loginB.value.accessToken;
      const devB = loginB.value.device.id;
      const imgHash = 'b'.repeat(64);

      const push1 = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            deviceId: devA,
            docs: [
              {
                id: 'doc-1',
                kind: 'article_clip',
                title: 'First Clip',
                contentMd: `Hello ![img](blob://${imgHash})`,
                tags: ['sync'],
                sourceUrl: 'https://example.com/1',
                wordCount: 10,
                assetHashes: [imgHash],
                baseVersion: 0,
              },
            ],
          }),
        }),
      );
      expect(push1.ok && push1.value.synced).toHaveLength(1);
      expect(push1.ok && push1.value.synced[0]?.version).toBe(1);
      const seq1 = push1.ok ? (push1.value.synced[0]?.syncSeq ?? 0) : 0;
      expect(seq1).toBeGreaterThan(0);

      const pullB1 = await jsonEnvelope<SyncPullResponse>(
        await app.request(`/v1/sync/pull?cursor=${seq1 - 1}`, {
          headers: { authorization: `Bearer ${tokenB}` },
        }),
      );
      expect(pullB1.ok && pullB1.value.docs).toHaveLength(1);
      expect(pullB1.ok && pullB1.value.nextCursor).toBe(seq1);

      const pushA2 = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            deviceId: devA,
            docs: [
              {
                id: 'doc-1',
                kind: 'article_clip',
                title: 'First Clip (Edited by A)',
                contentMd: 'Updated by A',
                tags: ['sync'],
                wordCount: 12,
                assetHashes: [],
                baseVersion: 1,
              },
            ],
          }),
        }),
      );
      expect(pushA2.ok && pushA2.value.synced[0]?.version).toBe(2);
      const seq2 = pushA2.ok ? (pushA2.value.synced[0]?.syncSeq ?? 0) : 0;
      expect(seq2).toBeGreaterThan(seq1);

      const stalePushB = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenB}`,
          },
          body: JSON.stringify({
            deviceId: devB,
            docs: [
              {
                id: 'doc-1',
                kind: 'article_clip',
                title: 'Stale Edit by B',
                contentMd: 'Conflicting edit',
                tags: ['sync'],
                wordCount: 14,
                assetHashes: [],
                baseVersion: 1,
              },
            ],
          }),
        }),
      );
      expect(stalePushB.ok && stalePushB.value.conflicts).toHaveLength(1);
      expect(stalePushB.ok && stalePushB.value.conflicts[0]?.serverDoc.version).toBe(2);

      const revokeA = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            deviceId: devA,
            revokes: [{ id: 'doc-1', baseVersion: 2 }],
          }),
        }),
      );
      expect(revokeA.ok && revokeA.value.revoked).toHaveLength(1);
      const seq3 = revokeA.ok ? (revokeA.value.revoked[0]?.syncSeq ?? 0) : 0;
      expect(seq3).toBeGreaterThan(seq2);

      const pullB2 = await jsonEnvelope<SyncPullResponse>(
        await app.request(`/v1/sync/pull?cursor=${seq2}`, {
          headers: { authorization: `Bearer ${tokenB}` },
        }),
      );
      expect(pullB2.ok && pullB2.value.docs).toHaveLength(1);
      expect(pullB2.ok && pullB2.value.docs[0]?.deletedAt).not.toBeNull();
    } finally {
      cleanup();
    }
  });

  it('isolates documents with identical IDs across users and handles idempotent stale revokes', async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const regA = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'tenant-a@example.com',
            password: 'password123',
            deviceName: 'DevA',
            platform: 'desktop_win',
          }),
        }),
      );
      const regB = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'tenant-b@example.com',
            password: 'password123',
            deviceName: 'DevB',
            platform: 'desktop_mac',
          }),
        }),
      );
      if (!regA.ok || !regB.ok) {
        throw new Error('auth failed');
      }

      const pushDocBody = (deviceId: string, title: string) =>
        JSON.stringify({
          deviceId,
          docs: [
            {
              id: 'shared-doc-id',
              kind: 'note',
              title,
              contentMd: `content for ${title}`,
              tags: [],
              wordCount: 3,
              assetHashes: [],
              baseVersion: 0,
            },
          ],
        });

      const resA = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${regA.value.accessToken}`,
          },
          body: pushDocBody(regA.value.device.id, 'User A Doc'),
        }),
      );
      const resB = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${regB.value.accessToken}`,
          },
          body: pushDocBody(regB.value.device.id, 'User B Doc'),
        }),
      );
      expect(resA.ok && resA.value.synced).toHaveLength(1);
      expect(resB.ok && resB.value.synced).toHaveLength(1);

      // Advance User A doc to version 2
      await app.request('/v1/sync/push', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${regA.value.accessToken}`,
        },
        body: JSON.stringify({
          deviceId: regA.value.device.id,
          docs: [
            {
              id: 'shared-doc-id',
              kind: 'note',
              title: 'User A Doc v2',
              contentMd: 'v2',
              tags: [],
              wordCount: 1,
              assetHashes: [],
              baseVersion: 1,
            },
          ],
        }),
      });

      // Revoke User A doc with stale baseVersion=1, then revoke again idempotently
      const rev1 = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${regA.value.accessToken}`,
          },
          body: JSON.stringify({
            deviceId: regA.value.device.id,
            revokes: [{ id: 'shared-doc-id', baseVersion: 1 }],
          }),
        }),
      );
      const rev2 = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${regA.value.accessToken}`,
          },
          body: JSON.stringify({
            deviceId: regA.value.device.id,
            revokes: [{ id: 'shared-doc-id', baseVersion: 1 }],
          }),
        }),
      );
      expect(rev1.ok && rev1.value.revoked).toHaveLength(1);
      expect(rev2.ok && rev2.value.revoked).toHaveLength(1);

      // User B's doc with the same ID must remain intact
      const pullB = await jsonEnvelope<SyncPullResponse>(
        await app.request('/v1/sync/pull?cursor=0', {
          headers: { authorization: `Bearer ${regB.value.accessToken}` },
        }),
      );
      expect(pullB.ok && pullB.value.docs).toHaveLength(1);
      expect(pullB.ok && pullB.value.docs[0]?.title).toBe('User B Doc');
      expect(pullB.ok && pullB.value.docs[0]?.deletedAt).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('rate-limits repeated /v1/auth/login attempts with 429 RATE_LIMITED', async () => {
    const { app, cleanup } = await createTestApp({
      authRateLimit: { loginMax: 2, registerMax: 2, windowMs: 60_000 },
      trustProxy: true,
    });
    try {
      const loginPayload = JSON.stringify({
        email: 'nobody@example.com',
        password: 'wrong-password',
        deviceName: 'Win',
        platform: 'desktop_win',
      });

      const first = await app.request('/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.10' },
        body: loginPayload,
      });
      const second = await app.request('/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.10' },
        body: loginPayload,
      });
      const third = await app.request('/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.10' },
        body: loginPayload,
      });

      expect(first.status).toBe(401);
      expect(second.status).toBe(401);
      expect(third.status).toBe(429);
      const thirdEnv = await jsonEnvelope<never>(third);
      expect(thirdEnv.ok).toBe(false);
      if (!thirdEnv.ok) {
        expect(thirdEnv.error.code).toBe('RATE_LIMITED');
      }
    } finally {
      cleanup();
    }
  });

  it('handles CORS preflight and allowlist headers cleanly', async () => {
    const { app, cleanup } = await createTestApp({
      cors: { allowedOrigins: ['https://web.clipopo.app'], nodeEnv: 'production' },
    });
    try {
      const allowedPreflight = await app.request('/v1/auth/login', {
        method: 'OPTIONS',
        headers: {
          origin: 'https://web.clipopo.app',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,authorization,x-trace-id',
        },
      });
      expect(allowedPreflight.status).toBe(204);
      expect(allowedPreflight.headers.get('access-control-allow-origin')).toBe(
        'https://web.clipopo.app',
      );
      expect(allowedPreflight.headers.get('access-control-expose-headers')).toContain('X-Trace-Id');

      const blockedPreflight = await app.request('/v1/auth/login', {
        method: 'OPTIONS',
        headers: {
          origin: 'https://untrusted.example',
          'access-control-request-method': 'POST',
        },
      });
      expect(blockedPreflight.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('serializes concurrent same-user pushes so syncSeq has no visibility gaps', async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const regA = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'concurrent@example.com',
            password: 'password123',
            deviceName: 'DevA',
            platform: 'desktop_win',
          }),
        }),
      );
      const loginB = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'concurrent@example.com',
            password: 'password123',
            deviceName: 'DevB',
            platform: 'desktop_mac',
          }),
        }),
      );
      if (!regA.ok || !loginB.ok) {
        throw new Error('auth failed');
      }

      const tokens = [regA.value.accessToken, loginB.value.accessToken];
      const pushResults = await Promise.all(
        Array.from({ length: 10 }, async (_, idx) => {
          const res = await app.request('/v1/sync/push', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${tokens[idx % 2]!}`,
            },
            body: JSON.stringify({
              docs: [
                {
                  id: `concurrent-doc-${idx}`,
                  kind: 'note',
                  title: `Concurrent ${idx}`,
                  contentMd: `Body ${idx}`,
                  tags: [],
                  wordCount: 6,
                  assetHashes: [],
                  baseVersion: 0,
                  clientMutationId: `dev:concurrent-doc-${idx}:1`,
                },
              ],
            }),
          });
          return jsonEnvelope<SyncPushResponse>(res);
        }),
      );

      const seqs: number[] = [];
      for (const env of pushResults) {
        expect(env.ok).toBe(true);
        if (env.ok) {
          expect(env.value.synced).toHaveLength(1);
          seqs.push(env.value.synced[0]!.syncSeq);
        }
      }
      seqs.sort((a, b) => a - b);
      expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      const pullRes = await jsonEnvelope<SyncPullResponse>(
        await app.request('/v1/sync/pull?cursor=0', {
          headers: { authorization: `Bearer ${tokens[0]!}` },
        }),
      );
      expect(pullRes.ok && pullRes.value.docs).toHaveLength(10);
      expect(pullRes.ok && pullRes.value.nextCursor).toBe(10);
    } finally {
      cleanup();
    }
  });

  it('handles idempotent mutation retries, isolates poison-pill docs, and derives deviceId from JWT', async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const regA = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'idempotent@example.com',
            password: 'password123',
            deviceName: 'DevA',
            platform: 'desktop_win',
          }),
        }),
      );
      if (!regA.ok) {
        throw new Error('register failed');
      }
      const token = regA.value.accessToken;

      const batch1 = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            docs: [
              {
                id: 'good-doc',
                kind: 'note',
                title: 'Good v1',
                contentMd: 'hello',
                tags: [],
                wordCount: 5,
                assetHashes: [],
                baseVersion: 0,
                clientMutationId: 'mut-good-1',
              },
              {
                id: 'poison-doc',
                kind: 'note',
                title: 'Missing baseVersion',
                contentMd: 'bad',
                tags: [],
                wordCount: 3,
                assetHashes: [],
                baseVersion: 99,
              },
            ],
          }),
        }),
      );
      expect(batch1.ok).toBe(true);
      if (!batch1.ok) {
        return;
      }
      expect(batch1.value.synced).toHaveLength(1);
      expect(batch1.value.synced[0]?.id).toBe('good-doc');
      expect(batch1.value.synced[0]?.version).toBe(1);
      expect(batch1.value.conflicts).toEqual([]);
      expect(batch1.value.rejected).toHaveLength(1);
      expect(batch1.value.rejected[0]).toMatchObject({
        id: 'poison-doc',
        reason: 'INVALID_BASE_VERSION',
      });

      const firstSeq = batch1.value.synced[0]!.syncSeq;

      // Retry v1 create with same clientMutationId -> idempotent ack, no conflict
      const retryCreate = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            docs: [
              {
                id: 'good-doc',
                kind: 'note',
                title: 'Good v1',
                contentMd: 'hello',
                tags: [],
                wordCount: 5,
                assetHashes: [],
                baseVersion: 0,
                clientMutationId: 'mut-good-1',
              },
            ],
          }),
        }),
      );
      expect(retryCreate.ok).toBe(true);
      if (retryCreate.ok) {
        expect(retryCreate.value.conflicts).toEqual([]);
        expect(retryCreate.value.synced[0]?.version).toBe(1);
        expect(retryCreate.value.synced[0]?.syncSeq).toBe(firstSeq);
      }

      // Advance to v2, then replay mut-good-2 -> idempotent v2 ack
      const updateV2 = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            docs: [
              {
                id: 'good-doc',
                kind: 'note',
                title: 'Good v2',
                contentMd: 'updated',
                tags: [],
                wordCount: 7,
                assetHashes: [],
                baseVersion: 1,
                clientMutationId: 'mut-good-2',
              },
            ],
          }),
        }),
      );
      expect(updateV2.ok && updateV2.value.synced[0]?.version).toBe(2);
      const secondSeq = updateV2.ok ? updateV2.value.synced[0]!.syncSeq : 0;

      const replayV2 = await jsonEnvelope<SyncPushResponse>(
        await app.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            docs: [
              {
                id: 'good-doc',
                kind: 'note',
                title: 'Good v2',
                contentMd: 'updated',
                tags: [],
                wordCount: 7,
                assetHashes: [],
                baseVersion: 1,
                clientMutationId: 'mut-good-2',
              },
            ],
          }),
        }),
      );
      expect(replayV2.ok).toBe(true);
      if (replayV2.ok) {
        expect(replayV2.value.conflicts).toEqual([]);
        expect(replayV2.value.synced[0]?.version).toBe(2);
        expect(replayV2.value.synced[0]?.syncSeq).toBe(secondSeq);
      }
    } finally {
      cleanup();
    }
  });

  it('rejects oversized buffered and chunked payloads with 413 ResultEnvelope', async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const regA = await jsonEnvelope<AuthSessionResponse>(
        await app.request('/v1/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'bodylimit@example.com',
            password: 'password123',
            deviceName: 'DevA',
            platform: 'desktop_win',
          }),
        }),
      );
      if (!regA.ok) {
        throw new Error('register failed');
      }

      const oversizedJson = JSON.stringify({ padding: 'x'.repeat(1_200_000) });
      const bufferedRes = await app.request('/v1/blobs/check', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${regA.value.accessToken}`,
          'x-trace-id': 'trace-buffered-413',
        },
        body: oversizedJson,
      });
      expect(bufferedRes.status).toBe(413);
      expect(bufferedRes.headers.get('x-trace-id')).toBe('trace-buffered-413');
      const bufferedEnv = await jsonEnvelope<never>(bufferedRes);
      expect(bufferedEnv.ok).toBe(false);
      if (!bufferedEnv.ok) {
        expect(bufferedEnv.error.code).toBe('INVALID_INPUT');
      }

      const chunk = new Uint8Array(300_000).fill(97);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < 5; i += 1) {
            controller.enqueue(chunk);
          }
          controller.close();
        },
      });
      const req = new Request('http://localhost/v1/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-trace-id': 'trace-chunked-413',
        },
        body: stream,
        duplex: 'half',
      });
      const chunkedRes = await app.fetch(req);
      expect(chunkedRes.status).toBe(413);
      expect(chunkedRes.headers.get('x-trace-id')).toBe('trace-chunked-413');
      const chunkedEnv = await jsonEnvelope<never>(chunkedRes);
      expect(chunkedEnv.ok).toBe(false);
      if (!chunkedEnv.ok) {
        expect(chunkedEnv.error.code).toBe('INVALID_INPUT');
      }
    } finally {
      cleanup();
    }
  });

  it('enforces registration toggle, invite code check, and /ready database readiness probe', async () => {
    const disabledStack = await createTestApp({ allowRegistration: false });
    try {
      const disabledRes = await disabledStack.app.request('/v1/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'closed@example.com',
          password: 'password123',
          deviceName: 'DevA',
          platform: 'desktop_win',
        }),
      });
      expect(disabledRes.status).toBe(403);
      const disabledEnv = await jsonEnvelope<never>(disabledRes);
      expect(disabledEnv.ok).toBe(false);
      if (!disabledEnv.ok) {
        expect(disabledEnv.error.code).toBe('FORBIDDEN');
      }
    } finally {
      disabledStack.cleanup();
    }

    const inviteStack = await createTestApp({ registrationInviteCode: 'secret-invite-2026' });
    try {
      const missingInviteRes = await inviteStack.app.request('/v1/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'invite1@example.com',
          password: 'password123',
          deviceName: 'DevA',
          platform: 'desktop_win',
        }),
      });
      expect(missingInviteRes.status).toBe(403);

      const wrongInviteRes = await inviteStack.app.request('/v1/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'invite1@example.com',
          password: 'password123',
          deviceName: 'DevA',
          platform: 'desktop_win',
          inviteCode: 'wrong-code',
        }),
      });
      expect(wrongInviteRes.status).toBe(403);

      const validInviteRes = await inviteStack.app.request('/v1/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'invite1@example.com',
          password: 'password123',
          deviceName: 'DevA',
          platform: 'desktop_win',
          inviteCode: 'secret-invite-2026',
        }),
      });
      expect(validInviteRes.status).toBe(201);

      const readyRes = await inviteStack.app.request('/ready');
      expect(readyRes.status).toBe(200);
      const readyEnv = await jsonEnvelope<{ status: string; database: string }>(readyRes);
      expect(readyEnv.ok && readyEnv.value.status).toBe('ready');
      expect(readyEnv.ok && readyEnv.value.database).toBe('ok');
    } finally {
      inviteStack.cleanup();
    }
  });
});
