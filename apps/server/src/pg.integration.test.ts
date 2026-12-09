import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type {
  AuthSessionResponse,
  BlobCheckResponse,
  ResultEnvelope,
  SyncPullResponse,
  SyncPushResponse,
} from '@clipopo/shared';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRuleRegistry, type RuleRegistry } from './clip/rule-registry.js';
import { createPgDb, type PgDbConnection } from './db/client.js';
import { users } from './db/schema.js';
import { loadServerEnv } from './env.js';
import { createServerApp, type ServerApp } from './http.js';
import { createPgRepositories } from './repositories/pg-repositories.js';
import { LocalCloudBlobStorage } from './storage/local-blob-storage.js';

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

async function jsonEnvelope<T>(res: Response): Promise<ResultEnvelope<T>> {
  return (await res.json()) as ResultEnvelope<T>;
}

const env = loadServerEnv();

describe.skipIf(!env.databaseUrl)('@clipopo/server PostgreSQL integration', () => {
  let pgConn: PgDbConnection | null = null;
  let ruleRegistry: RuleRegistry | null = null;
  let blobDir = '';
  let app: ServerApp;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    if (!env.databaseUrl) {
      throw new Error('DATABASE_URL is required');
    }
    blobDir = await mkdtemp(join(tmpdir(), 'clipopo-pg-test-'));
    const logger = createNoopLogger();
    pgConn = createPgDb(env.databaseUrl);
    ruleRegistry = await createRuleRegistry(logger);
    app = createServerApp(logger, {
      jwtSecret: 'pg-integration-test-jwt-secret-32chars',
      repos: createPgRepositories(pgConn.db),
      blobStorage: new LocalCloudBlobStorage(blobDir),
      ruleRegistry,
    });
  });

  afterAll(async () => {
    if (pgConn && createdUserIds.length > 0) {
      await pgConn.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (ruleRegistry) {
      ruleRegistry.close();
    }
    if (pgConn) {
      await pgConn.close();
    }
    if (blobDir) {
      await rm(blobDir, { recursive: true, force: true });
    }
  });

  it('persists auth, CAS blobs, monotonic syncSeq, version conflicts, and revokes in Postgres', async () => {
    const runId = randomUUID().slice(0, 8);
    const emailA = `pg-a-${runId}@example.com`;
    const emailB = `pg-b-${runId}@example.com`;

    const regARes = await app.request('/v1/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: emailA,
        password: 'password123',
        deviceName: 'WinMain',
        platform: 'desktop_win',
      }),
    });
    expect(regARes.status).toBe(201);
    const regA = await jsonEnvelope<AuthSessionResponse>(regARes);
    if (!regA.ok) {
      throw new Error('User A register failed');
    }
    createdUserIds.push(regA.value.user.id);

    const dupA = await app.request('/v1/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: emailA,
        password: 'password123',
        deviceName: 'WinDup',
        platform: 'desktop_win',
      }),
    });
    expect(dupA.status).toBe(409);

    const loginBRes = await app.request('/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: emailA,
        password: 'password123',
        deviceName: 'MacBook',
        platform: 'desktop_mac',
      }),
    });
    expect(loginBRes.status).toBe(200);
    const loginB = await jsonEnvelope<AuthSessionResponse>(loginBRes);
    if (!loginB.ok) {
      throw new Error('Device B login failed');
    }

    const meRes = await app.request('/v1/auth/me', {
      headers: { authorization: `Bearer ${loginB.value.accessToken}` },
    });
    expect(meRes.status).toBe(200);

    const regOtherRes = await app.request('/v1/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: emailB,
        password: 'password123',
        deviceName: 'OtherUser',
        platform: 'desktop_linux',
      }),
    });
    const regOther = await jsonEnvelope<AuthSessionResponse>(regOtherRes);
    if (!regOther.ok) {
      throw new Error('Other user register failed');
    }
    createdUserIds.push(regOther.value.user.id);

    const tokenA = regA.value.accessToken;
    const devA = regA.value.device.id;
    const tokenB = loginB.value.accessToken;
    const devB = loginB.value.device.id;
    const tokenOther = regOther.value.accessToken;

    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42]);
    const hash = createHash('sha256').update(bytes).digest('hex');

    const check1 = await jsonEnvelope<BlobCheckResponse>(
      await app.request('/v1/blobs/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ hashes: [hash] }),
      }),
    );
    expect(check1.ok && check1.value).toEqual({ existing: [], missing: [hash] });

    const putRes = await app.request(`/v1/blobs/${hash}`, {
      method: 'PUT',
      headers: { 'content-type': 'image/png', authorization: `Bearer ${tokenA}` },
      body: bytes,
    });
    expect(putRes.status).toBe(200);

    const check2 = await jsonEnvelope<BlobCheckResponse>(
      await app.request('/v1/blobs/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ hashes: [hash] }),
      }),
    );
    expect(check2.ok && check2.value).toEqual({ existing: [hash], missing: [] });

    const getB = await app.request(`/v1/blobs/${hash}`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(getB.status).toBe(200);
    expect(Array.from(new Uint8Array(await getB.arrayBuffer()))).toEqual(Array.from(bytes));

    const getOther = await app.request(`/v1/blobs/${hash}`, {
      headers: { authorization: `Bearer ${tokenOther}` },
    });
    expect(getOther.status).toBe(404);

    const docId = `pg-doc-${runId}`;
    const push1 = await jsonEnvelope<SyncPushResponse>(
      await app.request('/v1/sync/push', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          deviceId: devA,
          docs: [
            {
              id: docId,
              kind: 'article_clip',
              title: 'PG Sync Article',
              contentMd: `Content ![img](blob://${hash})`,
              tags: ['postgres'],
              sourceUrl: 'https://example.com/pg',
              wordCount: 15,
              assetHashes: [hash],
              baseVersion: 0,
            },
          ],
        }),
      }),
    );
    expect(push1.ok && push1.value.synced).toHaveLength(1);
    const ack1 = push1.ok ? push1.value.synced[0] : undefined;
    expect(ack1?.version).toBe(1);
    const seq1 = ack1?.syncSeq ?? 0;
    expect(seq1).toBeGreaterThan(0);

    const pullB1 = await jsonEnvelope<SyncPullResponse>(
      await app.request(`/v1/sync/pull?cursor=${seq1 - 1}`, {
        headers: { authorization: `Bearer ${tokenB}` },
      }),
    );
    expect(pullB1.ok && pullB1.value.docs.map((d) => d.id)).toContain(docId);

    const pushA2 = await jsonEnvelope<SyncPushResponse>(
      await app.request('/v1/sync/push', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          deviceId: devA,
          docs: [
            {
              id: docId,
              kind: 'article_clip',
              title: 'PG Sync Article v2',
              contentMd: 'Updated in Postgres',
              tags: ['postgres', 'v2'],
              wordCount: 19,
              assetHashes: [],
              baseVersion: 1,
            },
          ],
        }),
      }),
    );
    const ack2 = pushA2.ok ? pushA2.value.synced[0] : undefined;
    expect(ack2?.version).toBe(2);
    const seq2 = ack2?.syncSeq ?? 0;
    expect(seq2).toBeGreaterThan(seq1);

    const stalePushB = await jsonEnvelope<SyncPushResponse>(
      await app.request('/v1/sync/push', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenB}` },
        body: JSON.stringify({
          deviceId: devB,
          docs: [
            {
              id: docId,
              kind: 'article_clip',
              title: 'Stale B Edit',
              contentMd: 'Stale',
              tags: [],
              wordCount: 5,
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
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          deviceId: devA,
          revokes: [{ id: docId, baseVersion: 2 }],
        }),
      }),
    );
    expect(revokeA.ok && revokeA.value.revoked).toHaveLength(1);
    const seq3 = (revokeA.ok && revokeA.value.revoked[0]?.syncSeq) || 0;
    expect(seq3).toBeGreaterThan(seq2);

    const pullB2 = await jsonEnvelope<SyncPullResponse>(
      await app.request(`/v1/sync/pull?cursor=${seq2}`, {
        headers: { authorization: `Bearer ${tokenB}` },
      }),
    );
    expect(pullB2.ok && pullB2.value.docs).toHaveLength(1);
    expect(pullB2.ok && pullB2.value.docs[0]?.deletedAt).not.toBeNull();
  });
});
