import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { ok, type CloudDocument, type SyncPushRequest } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import type { DesktopAuthSession } from '../db/types.js';
import { MdMirrorService } from '../mirror/md-mirror.js';
import { CasBlobStore, toByteStream } from '../storage/cas-blob-store.js';
import { CloudBlobResolver } from '../storage/cloud-blob-resolver.js';
import { CloudApiClient } from './cloud-client.js';
import { SyncEngine } from './sync-engine.js';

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

interface MockServerHandle {
  readonly baseUrl: string;
  readonly setBeforePushHook: (hook: ((body: SyncPushRequest) => void) | null) => void;
  readonly setRejectUnauthorized: (enabled: boolean) => void;
  readonly getRequestCount: () => number;
  readonly getPushedDocIdsForUser: (token: string) => string[];
  readonly close: () => Promise<void>;
}

async function startMockCloudServer(): Promise<MockServerHandle> {
  const docs = new Map<string, CloudDocument>();
  const blobs = new Map<string, { data: Uint8Array; mimeType: string }>();
  const pushedByToken = new Map<string, string[]>();
  let beforePushHook: ((body: SyncPushRequest) => void) | null = null;
  let rejectUnauthorized = false;
  let requestCount = 0;
  let seq = 1;

  const docKey = (userId: string, docId: string): string => `${userId}:${docId}`;
  const resolveUserId = (req: IncomingMessage): string => {
    const auth = req.headers.authorization ?? '';
    return auth.startsWith('Bearer ') ? auth.slice(7).trim() : 'u1';
  };

  const readRaw = (req: IncomingMessage): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });

  const sendJson = (res: ServerResponse, status: number, value: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, traceId: 'test-trace', value }));
  };

  const server = createServer((req, res) => {
    void (async () => {
      requestCount += 1;
      if (rejectUnauthorized) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: false,
            traceId: 'test-trace',
            error: { code: 'UNAUTHORIZED', message: 'Token expired', retryable: false },
          }),
        );
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/v1/clip/site-specs') {
        sendJson(res, 200, { version: 'v1', count: 0, specs: [] });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/blobs/check') {
        const body = JSON.parse((await readRaw(req)).toString('utf8')) as { hashes: string[] };
        const existing = body.hashes.filter((h) => blobs.has(h));
        const missing = body.hashes.filter((h) => !blobs.has(h));
        sendJson(res, 200, { existing, missing });
        return;
      }
      if (req.method === 'PUT' && url.pathname.startsWith('/v1/blobs/')) {
        const hash = url.pathname.slice('/v1/blobs/'.length);
        const raw = await readRaw(req);
        blobs.set(hash, {
          data: new Uint8Array(raw),
          mimeType: req.headers['content-type'] ?? 'application/octet-stream',
        });
        sendJson(res, 200, { hash });
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/v1/blobs/')) {
        const hash = url.pathname.slice('/v1/blobs/'.length);
        const found = blobs.get(hash);
        if (!found) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': found.mimeType });
        res.end(Buffer.from(found.data));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/sync/push') {
        const userId = resolveUserId(req);
        const body = JSON.parse((await readRaw(req)).toString('utf8')) as SyncPushRequest;
        beforePushHook?.(body);
        const tokenLog = pushedByToken.get(userId) ?? [];
        for (const d of body.docs) {
          tokenLog.push(d.id);
        }
        pushedByToken.set(userId, tokenLog);
        const synced = [];
        const conflicts = [];
        const revoked = [];
        for (const d of body.docs) {
          const existing = docs.get(docKey(userId, d.id));
          if (!existing || existing.version === d.baseVersion) {
            const nextVer = (existing?.version ?? 0) + 1;
            const now = new Date().toISOString();
            const saved: CloudDocument = {
              id: d.id,
              userId,
              kind: d.kind,
              title: d.title,
              contentMd: d.contentMd,
              tags: d.tags,
              sourceUrl: d.sourceUrl ?? null,
              author: d.author ?? null,
              publishedAt: d.publishedAt ?? null,
              clipRule: d.clipRule ?? null,
              wordCount: d.wordCount,
              assetHashes: d.assetHashes,
              version: nextVer,
              syncSeq: seq++,
              createdAt: existing?.createdAt ?? now,
              updatedAt: now,
              deletedAt: d.deleted ? now : null,
            };
            docs.set(docKey(userId, d.id), saved);
            synced.push({ id: d.id, version: nextVer, syncSeq: saved.syncSeq, updatedAt: now });
          } else {
            conflicts.push({ id: d.id, reason: 'VERSION_MISMATCH' as const, serverDoc: existing });
          }
        }
        for (const r of body.revokes) {
          const existing = docs.get(docKey(userId, r.id));
          const now = new Date().toISOString();
          if (!existing) {
            revoked.push({ id: r.id, syncSeq: 0, deletedAt: now });
          } else if (existing.deletedAt !== null) {
            revoked.push({
              id: existing.id,
              syncSeq: existing.syncSeq,
              deletedAt: existing.deletedAt,
            });
          } else {
            const nextSeq = seq++;
            docs.set(docKey(userId, r.id), {
              ...existing,
              version: existing.version + 1,
              syncSeq: nextSeq,
              updatedAt: now,
              deletedAt: now,
            });
            revoked.push({ id: r.id, syncSeq: nextSeq, deletedAt: now });
          }
        }
        sendJson(res, 200, { synced, conflicts, revoked, rejected: [] });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/sync/pull') {
        const userId = resolveUserId(req);
        const cursor = Number(url.searchParams.get('cursor') ?? '0');
        const matched = Array.from(docs.values())
          .filter((d) => d.userId === userId && d.syncSeq > cursor)
          .sort((a, b) => a.syncSeq - b.syncSeq);
        const last = matched[matched.length - 1];
        sendJson(res, 200, {
          docs: matched,
          nextCursor: last ? last.syncSeq : cursor,
          hasMore: false,
        });
        return;
      }
      res.writeHead(404);
      res.end();
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock server');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    setBeforePushHook: (hook) => {
      beforePushHook = hook;
    },
    setRejectUnauthorized: (enabled) => {
      rejectUnauthorized = enabled;
    },
    getRequestCount: () => requestCount,
    getPushedDocIdsForUser: (token) => pushedByToken.get(token) ?? [],
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createSessionForUser(
  userId: string,
  email: string,
  serverUrl: string,
  deviceId: string,
): DesktopAuthSession {
  return {
    serverUrl,
    accessToken: userId,
    user: { id: userId, email, createdAt: '2026-12-09T00:00:00.000Z' },
    device: {
      id: deviceId,
      userId,
      name: deviceId,
      platform: 'desktop_win',
      lastSeenAt: '2026-12-09T00:00:00.000Z',
      createdAt: '2026-12-09T00:00:00.000Z',
    },
  };
}

function createDeviceNode(
  serverUrl: string,
  deviceId: string,
  userId = 'u1',
  options?: { readonly maxCloudBlobBytes?: number; readonly withBlobResolver?: boolean },
) {
  const dir = mkdtempSync(join(tmpdir(), `clipopo-${deviceId}-`));
  tempDirs.push(dir);
  const logger = createNoopLogger();
  const store = new LocalStore(join(dir, 'clipopo.db'));
  const cas = new CasBlobStore(join(dir, 'blobs'), store);
  const mirror = new MdMirrorService(store, cas, logger);
  const client = new CloudApiClient();
  const blobResolver = options?.withBlobResolver
    ? new CloudBlobResolver({ localStore: store, casStore: cas, cloudClient: client, logger })
    : undefined;
  const engine = new SyncEngine(store, cas, mirror, client, logger, {
    maxCloudBlobBytes: options?.maxCloudBlobBytes,
    blobResolver,
  });

  store.setAuthSession(createSessionForUser(userId, 'sync@example.com', serverUrl, deviceId));
  return { store, cas, mirror, dir, engine, client, logger };
}

describe('SyncEngine commit boundaries', () => {
  let server: MockServerHandle;
  let a: ReturnType<typeof createDeviceNode>;
  let b: ReturnType<typeof createDeviceNode>;

  beforeEach(async () => {
    server = await startMockCloudServer();
    a = createDeviceNode(server.baseUrl, 'sender');
    b = createDeviceNode(server.baseUrl, 'receiver');
  });

  afterEach(async () => {
    for (const device of [a, b]) {
      device.engine.stop();
      device.store.close();
    }
    await server.close();
  });

  it.each(['received', 'lost'])(
    'preserves a delete during the first push (ack %s)',
    async (ack) => {
      const { id } = a.store.createDocument({ kind: 'note', title: 'New', contentMd: 'initial' });
      const sent: SyncPushRequest['docs'] = [];
      server.setBeforePushHook(({ docs }) => {
        sent.push(...docs);
        if (docs[0]?.baseVersion === 0) a.store.softDeleteDocument(id);
      });
      if (ack === 'lost') {
        const send = a.client.pushSync.bind(a.client);
        vi.spyOn(a.client, 'pushSync').mockImplementationOnce(async (...args) => {
          await send(...args);
          throw new Error('connection lost after commit');
        });
        expect((await a.engine.syncNow('interrupted')).status).toBe('error');
      }

      expect((await a.engine.syncNow('sync')).status).toBe('ok');
      expect(a.store.listDocuments()).toEqual([]);
      expect(sent).toMatchObject([
        { id, baseVersion: 0, deleted: false },
        { id, baseVersion: 1, deleted: true },
      ]);
      expect(a.store.getPendingUploadDocs()).toEqual([]);
      await b.engine.syncNow('verify');
      expect(b.store.getDocument(id)).toMatchObject({ syncStatus: 'deleted', baseVersion: 2 });
      expect(b.store.listDocuments()).toEqual([]);
    },
  );

  it('never sends a document deleted before its first upload starts', async () => {
    const { id } = a.store.createDocument({ kind: 'note', title: 'Draft', contentMd: 'local' });
    a.store.softDeleteDocument(id);
    expect((await a.engine.syncNow('sync')).status).toBe('ok');
    expect(server.getPushedDocIdsForUser('u1')).toEqual([]);
    expect(a.store.getPendingUploadDocs()).toEqual([]);
  });

  it('preserves the last edit made while a push conflict is downloading assets', async () => {
    const { id } = a.store.createDocument({ kind: 'note', title: 'Note', contentMd: 'base' });
    await a.engine.syncNow('seed');
    await b.engine.syncNow('seed');
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = createHash('sha256').update(bytes).digest('hex');
    await a.cas.ingest({ kind: 'byte_stream', mimeType: 'image/png', stream: toByteStream(bytes) });
    a.store.updateDocument(id, { contentMd: 'remote', assetHashes: [hash] });
    await a.engine.syncNow('remote edit');

    b.store.updateDocument(id, { contentMd: 'local v2' });
    const download = b.client.downloadBlob.bind(b.client);
    vi.spyOn(b.client, 'downloadBlob').mockImplementationOnce(async (...args) => {
      const result = await download(...args);
      b.store.updateDocument(id, { contentMd: 'local v3', tags: ['latest'] });
      return result;
    });
    expect(await b.engine.syncNow('resolve')).toMatchObject({ status: 'ok', conflicts: 1 });
    expect(b.store.getDocument(id)?.contentMd).toBe('remote');
    await b.engine.syncNow('retry');
    const copies = b.store.listDocuments().filter((doc) => doc.conflictOf === id);
    expect(copies).toMatchObject([
      { contentMd: 'local v3', tags: ['latest'], syncStatus: 'conflict', syncPolicy: 'local_only' },
    ]);
    expect(b.store.getPendingUploadDocs()).toEqual([]);
  });

  it('rolls back a partial conflict and retries exactly once despite a mirror error', async () => {
    const { id } = a.store.createDocument({ kind: 'note', title: 'Note', contentMd: 'base' });
    await a.engine.syncNow('seed');
    await b.engine.syncNow('seed');
    a.store.updateDocument(id, { contentMd: 'remote' });
    await a.engine.syncNow('remote edit');
    b.store.updateDocument(id, { contentMd: 'local' });

    const db = b.store.getDatabase();
    db.exec(`CREATE TEMP TRIGGER fail_remote BEFORE UPDATE ON documents
      WHEN NEW.content_md = 'remote' BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
    expect((await b.engine.syncNow('fail')).status).toBe('error');
    expect(b.store.getSyncCursor()).toBe(1);
    expect(b.store.listDocuments()).toMatchObject([
      { contentMd: 'local', syncStatus: 'pending_upload' },
    ]);
    db.exec('DROP TRIGGER fail_remote');

    const mirror = vi.spyOn(b.mirror, 'syncDocument').mockRejectedValueOnce(new Error('offline'));
    expect(await b.engine.syncNow('retry')).toMatchObject({ status: 'ok', conflicts: 1 });
    expect(mirror).toHaveBeenCalledWith(expect.objectContaining({ id, contentMd: 'remote' }));
    expect(b.store.getSyncCursor()).toBe(2);
    expect(b.store.listDocuments().filter((doc) => doc.conflictOf === id)).toHaveLength(1);
  });

  it.each(['success', 'failure'])(
    'stops on an account switch during pull mirroring (%s)',
    async (outcome) => {
      a.store.createDocument({ kind: 'note', title: 'A', contentMd: 'private' });
      await a.engine.syncNow('seed');
      const mirror = vi.spyOn(b.mirror, 'syncDocument').mockImplementationOnce(() => {
        b.store.setAuthSession(
          createSessionForUser('u2', 'b@example.com', server.baseUrl, 'other'),
        );
        b.store.setSyncCursor(80);
        return outcome === 'failure' ? Promise.reject(new Error('offline')) : Promise.resolve();
      });
      expect((await b.engine.syncNow('pull')).status).toBe('unauthenticated');
      expect(mirror).toHaveBeenCalledOnce();
      expect(b.store.getSyncCursor()).toBe(80);
      expect(b.store.listDocuments()).toEqual([]);
    },
  );

  it('advances the cursor past all docs even if the mirror directory is unavailable', async () => {
    const targetDir = join(b.dir, 'not-a-directory');
    writeFileSync(targetDir, 'user file');
    b.store.setMirrorConfig({ enabled: true, targetDir });
    const warn = vi.spyOn(b.logger, 'warn');
    for (const title of ['first', 'second']) {
      a.store.createDocument({ kind: 'note', title, contentMd: title });
    }
    await a.engine.syncNow('seed');
    expect(await b.engine.syncNow('pull')).toMatchObject({ status: 'ok', pulled: 2 });
    expect(b.store.listDocuments()).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(b.store.getSyncCursor()).toBe(2);
    expect(await b.engine.syncNow('again')).toMatchObject({ status: 'ok', pulled: 0 });
  });
});

describe('SyncEngine (Device A <-> Device B)', () => {
  it('does not send the new account’s pending documents after awaiting site specs', async () => {
    const { store, engine, client } = createDeviceNode('https://example.com', 'device');
    try {
      const push = vi.spyOn(client, 'pushSync');
      const pull = vi.spyOn(client, 'pullSync');
      vi.spyOn(client, 'getSiteSpecs').mockImplementation(async () => {
        await Promise.resolve();
        store.setAuthSession(
          createSessionForUser('u2', 'other@example.com', 'https://example.com', 'device'),
        );
        store.createDocument({ kind: 'note', title: 'private B', contentMd: 'secret' });
        return ok({ version: 'v1', count: 0, specs: [] });
      });
      expect((await engine.syncNow('switch')).status).toBe('unauthenticated');
      expect(push).not.toHaveBeenCalled();
      expect(pull).not.toHaveBeenCalled();
      expect(store.getPendingUploadDocs()).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it('stops before posting documents after switching accounts during blob checks, even after returning', async () => {
    const { store, engine, client } = createDeviceNode('https://example.com', 'device');
    try {
      const push = vi.spyOn(client, 'pushSync');
      const original = store.getAuthSession();
      store.createDocument({
        kind: 'note',
        title: 'A',
        contentMd: '',
        assetHashes: ['a'.repeat(64)],
      });
      vi.spyOn(client, 'getSiteSpecs').mockResolvedValue(
        ok({ version: 'v1', count: 0, specs: [] }),
      );
      const check = vi.spyOn(client, 'checkBlobs').mockImplementation(async () => {
        await Promise.resolve();
        store.setAuthSession(null);
        store.setAuthSession(original);
        return ok({ existing: [], missing: [] });
      });
      expect((await engine.syncNow('switch')).status).toBe('unauthenticated');
      expect(check).toHaveBeenCalledOnce();
      expect(push).not.toHaveBeenCalled();
      expect(store.getAuthSession()).toEqual(original);
    } finally {
      store.close();
    }
  });

  it('syncs documents and CAS blobs across two devices, handles conflicts, and propagates revokes', async () => {
    const mock = await startMockCloudServer();
    const devA = createDeviceNode(mock.baseUrl, 'devA');
    const devB = createDeviceNode(mock.baseUrl, 'devB');

    try {
      const imgBytes = new Uint8Array([137, 80, 78, 71, 9, 8, 7]);
      const expectedHash = createHash('sha256').update(imgBytes).digest('hex');
      await devA.cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: toByteStream(imgBytes),
      });

      devA.store.createDocument({
        id: 'doc-sync-1',
        kind: 'article_clip',
        title: 'Synced Post',
        contentMd: `Text ![img](blob://${expectedHash})`,
        assetHashes: [expectedHash],
      });

      const resA1 = await devA.engine.syncNow('test');
      expect(resA1.status).toBe('ok');
      expect(resA1.synced).toBe(1);

      const resB1 = await devB.engine.syncNow('test');
      expect(resB1.status).toBe('ok');
      expect(resB1.pulled).toBe(1);

      const bDoc = devB.store.getDocument('doc-sync-1');
      expect(bDoc?.title).toBe('Synced Post');
      expect(bDoc?.baseVersion).toBe(1);
      const bBlob = await devB.cas.readBytes(expectedHash);
      expect(Array.from(bBlob?.data ?? [])).toEqual(Array.from(imgBytes));

      // Concurrent edit: A updates first -> B pushes stale edit -> conflict copy created on B
      devA.store.updateDocument('doc-sync-1', { contentMd: 'Updated on A (v2)' });
      await devA.engine.syncNow('test');

      devB.store.updateDocument('doc-sync-1', { contentMd: 'Offline edit on B' });
      const resB2 = await devB.engine.syncNow('test');
      expect(resB2.conflicts).toBe(1);

      const bDocs = devB.store.listDocuments();
      expect(
        bDocs.some(
          (d) =>
            d.title === 'Synced Post' &&
            d.syncStatus === 'conflict' &&
            d.conflictOf === 'doc-sync-1',
        ),
      ).toBe(true);
      expect(devB.store.getDocument('doc-sync-1')?.contentMd).toBe('Updated on A (v2)');

      // A switches to local_only -> revokes cloud copy -> B receives tombstone
      devA.store.setDocumentSyncPolicy('doc-sync-1', 'local_only');
      const resA3 = await devA.engine.syncNow('test');
      expect(resA3.revoked).toBe(1);
      expect(devA.store.getDocument('doc-sync-1')?.syncStatus).toBe('local');

      await devB.engine.syncNow('test');
      expect(devB.store.getDocument('doc-sync-1')?.deletedAt).not.toBeNull();
    } finally {
      devA.engine.stop();
      devB.engine.stop();
      devA.store.close();
      devB.store.close();
      await mock.close();
    }
  });

  it('re-queues concurrent local edits made during in-flight push without losing updates', async () => {
    const mock = await startMockCloudServer();
    const devA = createDeviceNode(mock.baseUrl, 'devA', 'u1');
    const devB = createDeviceNode(mock.baseUrl, 'devB', 'u1');

    try {
      devA.store.createDocument({
        id: 'doc-inflight',
        kind: 'note',
        title: 'Inflight Note',
        contentMd: 'v1 content',
      });

      let triggered = false;
      mock.setBeforePushHook((body) => {
        if (!triggered && body.docs.some((d) => d.id === 'doc-inflight' && d.baseVersion === 0)) {
          triggered = true;
          devA.store.updateDocument('doc-inflight', { contentMd: 'v2 edit while v1 in flight' });
        }
      });

      const res = await devA.engine.syncNow('test');
      expect(res.status).toBe('ok');

      const docA = devA.store.getDocument('doc-inflight');
      expect(docA?.syncStatus).toBe('synced');
      expect(docA?.baseVersion).toBe(2);

      await devB.engine.syncNow('test');
      expect(devB.store.getDocument('doc-inflight')?.contentMd).toBe('v2 edit while v1 in flight');
    } finally {
      devA.engine.stop();
      devB.engine.stop();
      devA.store.close();
      devB.store.close();
      await mock.close();
    }
  });

  it('completes revoke idempotently even when cloud version advanced ahead of local baseVersion', async () => {
    const mock = await startMockCloudServer();
    const devA = createDeviceNode(mock.baseUrl, 'devA', 'u1');
    const devB = createDeviceNode(mock.baseUrl, 'devB', 'u1');

    try {
      devA.store.createDocument({
        id: 'doc-stale-revoke',
        kind: 'note',
        title: 'Revoke Test',
        contentMd: 'v1',
      });
      await devA.engine.syncNow('test');

      // Device B updates cloud to v2
      await devB.engine.syncNow('test');
      devB.store.updateDocument('doc-stale-revoke', { contentMd: 'v2 from B' });
      await devB.engine.syncNow('test');

      // Device A (still at baseVersion=1) revokes to local_only
      devA.store.setDocumentSyncPolicy('doc-stale-revoke', 'local_only');
      const resA = await devA.engine.syncNow('test');
      expect(resA.status).toBe('ok');
      expect(resA.revoked).toBe(1);
      expect(devA.store.getDocument('doc-stale-revoke')?.syncStatus).toBe('local');
      expect(devA.store.getDocument('doc-stale-revoke')?.baseVersion).toBe(0);
    } finally {
      devA.engine.stop();
      devB.engine.stop();
      devA.store.close();
      devB.store.close();
      await mock.close();
    }
  });

  it('never leaks User A pending documents when switching to User B on the same device', async () => {
    const mock = await startMockCloudServer();
    const node = createDeviceNode(mock.baseUrl, 'shared-pc', 'user-a');

    try {
      node.store.createDocument({
        id: 'user-a-private',
        kind: 'note',
        title: 'User A Private',
        contentMd: 'secret A',
      });

      // Logout User A without syncing, then login User B
      node.store.setAuthSession(null);
      node.store.setAuthSession(
        createSessionForUser('user-b', 'b@example.com', mock.baseUrl, 'shared-pc-b'),
      );
      node.store.claimUnownedDocuments('user-b');

      const resB = await node.engine.syncNow('login-b');
      expect(resB.status).toBe('ok');
      expect(resB.synced).toBe(0);
      expect(mock.getPushedDocIdsForUser('user-b')).toEqual([]);
    } finally {
      node.engine.stop();
      node.store.close();
      await mock.close();
    }
  });

  it('clears expired auth session on 401 UNAUTHORIZED and stops retrying on subsequent syncs', async () => {
    const mock = await startMockCloudServer();
    const node = createDeviceNode(mock.baseUrl, 'dev-expired', 'user-exp');

    try {
      mock.setRejectUnauthorized(true);
      const first = await node.engine.syncNow('poll');
      expect(first.status).toBe('unauthenticated');
      expect(first.errorCode).toBe('UNAUTHORIZED');
      expect(node.store.getAuthSession()).toBeNull();

      const countAfterExpiry = mock.getRequestCount();
      const second = await node.engine.syncNow('poll');
      expect(second.status).toBe('unauthenticated');
      expect(mock.getRequestCount()).toBe(countAfterExpiry);
    } finally {
      node.engine.stop();
      node.store.close();
      await mock.close();
    }
  });

  it('skips uploading oversized video blobs while syncing note markdown and small thumbnails', async () => {
    const mock = await startMockCloudServer();
    const devA = createDeviceNode(mock.baseUrl, 'devA-video', 'u1', { maxCloudBlobBytes: 16 });
    const devB = createDeviceNode(mock.baseUrl, 'devB-video', 'u1', { maxCloudBlobBytes: 16 });

    try {
      const thumb = new Uint8Array([1, 2, 3, 4]);
      const video = new Uint8Array(32).fill(9);
      const thumbRes = await devA.cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: toByteStream(thumb),
      });
      const videoRes = await devA.cas.ingest({
        kind: 'byte_stream',
        mimeType: 'video/mp4',
        stream: toByteStream(video),
      });
      if (!thumbRes.ok || !videoRes.ok) {
        throw new Error('ingest failed');
      }

      devA.store.createDocument({
        id: 'video-note-1',
        kind: 'video_note',
        title: 'Local Video Note',
        contentMd: `Thumb ![t](blob://${thumbRes.value.hash})\nVideo [v](blob://${videoRes.value.hash})`,
        assetHashes: [thumbRes.value.hash, videoRes.value.hash],
      });

      const syncA = await devA.engine.syncNow('test');
      expect(syncA.status).toBe('ok');
      expect(syncA.synced).toBe(1);

      const syncB = await devB.engine.syncNow('test');
      expect(syncB.status).toBe('ok');
      expect(syncB.pulled).toBe(1);

      const pulled = devB.store.getDocument('video-note-1');
      expect(pulled?.title).toBe('Local Video Note');
      expect(await devB.cas.readBytes(thumbRes.value.hash)).not.toBeNull();
      expect(await devB.cas.readBytes(videoRes.value.hash)).toBeNull();
    } finally {
      devA.engine.stop();
      devB.engine.stop();
      devA.store.close();
      devB.store.close();
      await mock.close();
    }
  });

  it('backfills missing local CAS blobs for previously synced documents and refreshes markdown mirror', async () => {
    const mock = await startMockCloudServer();
    const devA = createDeviceNode(mock.baseUrl, 'devA-backfill', 'u1');
    const devB = createDeviceNode(mock.baseUrl, 'devB-backfill', 'u1', { withBlobResolver: true });

    try {
      const mirrorDir = join(devB.dir, 'mirror');
      devB.store.setMirrorConfig({ enabled: true, targetDir: mirrorDir });

      const imgBytes = new Uint8Array([137, 80, 78, 71, 42, 99]);
      const ingested = await devA.cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: toByteStream(imgBytes),
      });
      if (!ingested.ok) {
        throw new Error('ingest failed');
      }
      const hash = ingested.value.hash;

      devA.store.createDocument({
        id: 'backfill-doc-1',
        kind: 'article_clip',
        title: 'Backfill Target',
        contentMd: `Body ![pic](blob://${hash})`,
        assetHashes: [hash],
      });
      await devA.engine.syncNow('push-from-a');

      const syncB1 = await devB.engine.syncNow('pull-to-b');
      expect(syncB1.status).toBe('ok');
      expect(await devB.cas.readBytes(hash)).toEqual({ data: imgBytes, mimeType: 'image/png' });

      // Simulate missing local blob after cursor has already advanced
      await devB.cas.remove(hash);
      expect(await devB.cas.readBytes(hash)).toBeNull();

      const syncB2 = await devB.engine.syncNow('poll-backfill');
      expect(syncB2.status).toBe('ok');
      expect(await devB.cas.readBytes(hash)).toEqual({ data: imgBytes, mimeType: 'image/png' });
      expect(
        existsSync(
          join(mirrorDir, 'Backfill-Target-backfill', 'assets', `${hash.slice(0, 12)}.png`),
        ),
      ).toBe(true);
    } finally {
      devA.engine.stop();
      devB.engine.stop();
      devA.store.close();
      devB.store.close();
      await mock.close();
    }
  });
});
