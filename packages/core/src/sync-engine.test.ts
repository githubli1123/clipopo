import {
  createAppError,
  err,
  ok,
  type BlobHash,
  type CloudDocument,
  type SyncPullResponse,
} from '@clipopo/shared';
import { describe, expect, it, vi } from 'vitest';
import type { LoggerPort } from './ports.js';
import { CoreSyncEngine } from './sync-engine.js';
import type {
  SyncBlobStorePort,
  SyncCloudClientPort,
  SyncLocalStorePort,
  SyncSession,
} from './sync-ports.js';

const date = '2026-12-10T00:00:00.000Z';
const session: SyncSession = {
  serverUrl: 'https://example.org',
  accessToken: 'token',
  user: { id: 'u1', email: 'u1@example.com', createdAt: date },
  device: {
    id: 'device',
    userId: 'u1',
    name: 'Laptop',
    platform: 'desktop_mac',
    lastSeenAt: date,
    createdAt: date,
  },
};

function doc(syncSeq: number, overrides: Partial<CloudDocument> = {}): CloudDocument {
  return {
    id: `note-${syncSeq}`,
    kind: 'note',
    userId: session.user.id,
    title: 'Note',
    contentMd: 'hello',
    tags: [],
    sourceUrl: null,
    author: null,
    publishedAt: null,
    clipRule: null,
    wordCount: 5,
    assetHashes: [],
    version: 1,
    syncSeq,
    createdAt: date,
    updatedAt: date,
    deletedAt: null,
    ...overrides,
  };
}

function page(docs: CloudDocument[], nextCursor: number, hasMore = false) {
  return ok<SyncPullResponse>({ docs, nextCursor, hasMore });
}

function setup() {
  const signal = { aborted: false };
  let cursor = 0;
  let current: SyncSession | null = session;
  const setAuthSession = vi.fn((next: SyncSession | null) => {
    current = next;
  });
  const applyRemoteDocument = vi.fn((remote: CloudDocument) => ({ doc: remote, applied: true }));
  const store = {
    workspaceSignal: signal,
    getAuthSession: () => current,
    setAuthSession,
    getCachedSiteSpecs: () => ({ version: 'v1', specs: [] }),
    setCachedSiteSpecs: vi.fn(),
    applyRemoteDocument,
    getSyncCursor: () => cursor,
    setSyncCursor: vi.fn((value: number) => {
      cursor = value;
    }),
  } satisfies SyncLocalStorePort<CloudDocument>;
  const blobs = {
    has: vi.fn<SyncBlobStorePort['has']>().mockResolvedValue(ok(false)),
    ingestBytes: vi
      .fn<SyncBlobStorePort['ingestBytes']>()
      .mockResolvedValue(
        ok({ hash: 'a'.repeat(64) as BlobHash, byteSize: 2, mimeType: 'image/png' }),
      ),
  } satisfies SyncBlobStorePort;
  const pull = vi.fn<SyncCloudClientPort['pullSync']>().mockResolvedValue(page([], 0));
  const cloud = {
    getSiteSpecs: vi
      .fn<SyncCloudClientPort['getSiteSpecs']>()
      .mockResolvedValue(ok({ version: 'v1', count: 0, specs: [] })),
    downloadBlob: vi
      .fn<SyncCloudClientPort['downloadBlob']>()
      .mockResolvedValue(ok({ data: new Uint8Array([1, 2]), mimeType: 'image/png' })),
    pullSync: pull,
  } satisfies SyncCloudClientPort;
  const mirror = { syncDocument: vi.fn().mockResolvedValue(undefined) };
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: (): LoggerPort => logger,
  } satisfies LoggerPort;
  const clock = { nowIso: () => date, nowMs: vi.fn(() => 0) };
  const engine = new CoreSyncEngine({
    localStore: store,
    cloudClient: cloud,
    blobStore: blobs,
    mirror,
    logger,
    clock,
  });
  return { engine, store, applyRemoteDocument, signal, cloud, pull, blobs, mirror, logger, clock };
}

describe('CoreSyncEngine pulls the server’s committed documents', () => {
  it('advances only complete pages, skips stale writes and exports soft deletions without downloading deleted assets', async () => {
    const { engine, store, applyRemoteDocument, cloud, pull, blobs, mirror } = setup();
    const hash = 'a'.repeat(64);
    const deleted = doc(4, { deletedAt: date, assetHashes: [hash] });
    applyRemoteDocument.mockReturnValueOnce({ doc: doc(3), applied: false });
    pull
      .mockResolvedValueOnce(page([doc(1), doc(3, { assetHashes: [hash] })], 3, true))
      .mockResolvedValueOnce(page([deleted], 4));
    expect(await engine.syncNow('manual')).toEqual({ status: 'ok', pulled: 2 });
    expect(pull.mock.calls).toEqual([
      [session, 0, 100],
      [session, 3, 100],
    ]);
    expect(store.setSyncCursor).toHaveBeenNthCalledWith(1, 3);
    expect(store.getSyncCursor()).toBe(4);
    expect(mirror.syncDocument).toHaveBeenCalledTimes(2);
    expect(mirror.syncDocument).toHaveBeenLastCalledWith(deleted);
    expect(cloud.downloadBlob).toHaveBeenCalledExactlyOnceWith(session, hash);
    expect(blobs.ingestBytes).toHaveBeenCalledWith(new Uint8Array([1, 2]), 'image/png');
    expect(engine.getStatus()).toEqual({
      state: 'idle',
      lastSyncedAt: date,
      lastError: null,
      lastErrorCode: null,
    });
  });

  it('starts a fresh read after a write, coalescing only reads that have not yet begun', async () => {
    const { engine, pull, store } = setup();
    const started = Promise.withResolvers<void>();
    const first = Promise.withResolvers<ReturnType<typeof page>>();
    pull
      .mockImplementationOnce(() => {
        started.resolve();
        return first.promise;
      })
      .mockResolvedValueOnce(page([doc(2), doc(3)], 3));
    const inFlight = engine.syncNow('poll');
    await started.promise;
    expect(engine.getStatus().state).toBe('syncing');
    const afterWrite = engine.syncNow('write');
    const afterSecondWrite = engine.syncNow('write');
    expect(pull).toHaveBeenCalledOnce();
    first.resolve(page([doc(1)], 1));
    await expect(inFlight).resolves.toEqual({ status: 'ok', pulled: 1 });
    await expect(afterWrite).resolves.toEqual({ status: 'ok', pulled: 2 });
    await expect(afterSecondWrite).resolves.toEqual({ status: 'ok', pulled: 2 });
    expect(pull).toHaveBeenCalledTimes(2);
    expect(pull).toHaveBeenLastCalledWith(session, 1, 100);
    expect(store.getSyncCursor()).toBe(3);
  });

  it('resumes at the last successful page after a failed cache write', async () => {
    const { engine, pull, applyRemoteDocument, store } = setup();
    pull.mockResolvedValueOnce(page([doc(1)], 1, true)).mockResolvedValue(page([doc(2)], 2));
    applyRemoteDocument
      .mockReturnValueOnce({ doc: doc(1), applied: true })
      .mockImplementationOnce(() => {
        throw new Error('Disk full');
      });
    expect(await engine.syncNow('manual')).toMatchObject({
      status: 'error',
      pulled: 1,
      error: 'Disk full',
    });
    expect(store.getSyncCursor()).toBe(1);
    expect(await engine.syncNow('manual')).toEqual({ status: 'ok', pulled: 1 });
    expect(pull).toHaveBeenLastCalledWith(session, 1, 100);
    expect(store.getSyncCursor()).toBe(2);
  });

  it('isolates an export failure and records that an unavailable asset needs backfill', async () => {
    const { engine, pull, store, cloud, logger, mirror } = setup();
    const hash = 'a'.repeat(64);
    pull.mockResolvedValue(page([doc(1, { assetHashes: [hash] })], 1));
    cloud.downloadBlob.mockResolvedValue(err(createAppError('NOT_FOUND', 'missing')));
    mirror.syncDocument.mockRejectedValueOnce(new Error('Read only'));
    expect(await engine.syncNow('manual')).toEqual({ status: 'ok', pulled: 1 });
    expect(store.getSyncCursor()).toBe(1);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('checks ownership before downloading assets or applying any document', async () => {
    const { engine, store, pull, cloud } = setup();
    pull.mockResolvedValue(page([doc(1, { userId: 'other', assetHashes: ['a'.repeat(64)] })], 1));
    expect(await engine.syncNow('manual')).toMatchObject({
      status: 'error',
      errorCode: 'FORBIDDEN',
    });
    expect(store.getSyncCursor()).toBe(0);
    expect(store.applyRemoteDocument).not.toHaveBeenCalled();
    expect(cloud.downloadBlob).not.toHaveBeenCalled();
  });

  it('clears an expired credential and stops polling it', async () => {
    const { engine, store, pull } = setup();
    pull.mockResolvedValue(err(createAppError('UNAUTHORIZED', 'Token expired')));
    expect(await engine.syncNow('poll')).toMatchObject({
      status: 'unauthenticated',
      errorCode: 'UNAUTHORIZED',
    });
    expect(engine.getStatus().lastErrorCode).toBe('UNAUTHORIZED');
    expect(store.getAuthSession()).toBeNull();
    expect(await engine.syncNow('poll')).toEqual({ status: 'unauthenticated', pulled: 0 });
    expect(pull).toHaveBeenCalledOnce();
  });

  it('does not clear a replacement credential on a late 401', async () => {
    const { engine, store, pull } = setup();
    const next = { ...session, accessToken: 'new-token' };
    pull.mockImplementationOnce(() => {
      store.setAuthSession(next);
      return Promise.resolve(err(createAppError('UNAUTHORIZED', 'Old token expired')));
    });
    expect(await engine.syncNow('poll')).toEqual({ status: 'unauthenticated', pulled: 0 });
    expect(store.getAuthSession()).toEqual(next);
    expect(store.setSyncCursor).not.toHaveBeenCalled();
  });

  it('does not apply or mirror an attachment after leaving and returning to the same account', async () => {
    const { engine, pull, store, signal, cloud, blobs, mirror } = setup();
    pull.mockResolvedValue(page([doc(1, { assetHashes: ['a'.repeat(64)] })], 1));
    cloud.downloadBlob.mockImplementationOnce(() => {
      signal.aborted = true;
      return Promise.resolve(ok({ data: new Uint8Array([3]), mimeType: 'image/png' }));
    });
    expect(await engine.syncNow('poll')).toEqual({ status: 'unauthenticated', pulled: 0 });
    expect(blobs.ingestBytes).not.toHaveBeenCalled();
    expect(store.applyRemoteDocument).not.toHaveBeenCalled();
    expect(store.setSyncCursor).not.toHaveBeenCalled();
    expect(mirror.syncDocument).not.toHaveBeenCalled();
  });

  it('refreshes site rules after ten minutes or when switching servers', async () => {
    const { engine, store, cloud, clock } = setup();
    await engine.syncNow('startup');
    await engine.syncNow('poll');
    expect(cloud.getSiteSpecs).toHaveBeenCalledOnce();
    expect(store.setCachedSiteSpecs).toHaveBeenCalledWith({ version: 'v1', specs: [] });
    clock.nowMs.mockReturnValue(600_000);
    await engine.syncNow('poll');
    expect(cloud.getSiteSpecs).toHaveBeenCalledTimes(2);
    store.setAuthSession({ ...session, serverUrl: 'https://example.net' });
    await engine.syncNow('login');
    expect(cloud.getSiteSpecs).toHaveBeenCalledTimes(3);
  });
});
