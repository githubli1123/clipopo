import {
  BLOB_CHECK_MAX_HASHES,
  createAppError,
  err,
  ok,
  type CloudDocument,
  type SyncPushRequest,
} from '@clipopo/shared';
import { describe, expect, it, vi } from 'vitest';
import type { LoggerPort } from './ports.js';
import { CoreSyncEngine } from './sync-engine.js';
import type {
  SyncBlobStorePort,
  SyncCloudClientPort,
  SyncLocalDocument,
  SyncLocalStorePort,
  SyncSession,
} from './sync-ports.js';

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

function createSampleSession(): SyncSession {
  return {
    serverUrl: 'http://127.0.0.1:8787',
    accessToken: 'jwt-1',
    user: { id: 'u1', email: 'u1@example.com', createdAt: '2026-12-10T00:00:00.000Z' },
    device: {
      id: 'd1',
      userId: 'u1',
      name: 'Win',
      platform: 'desktop_win',
      lastSeenAt: '2026-12-10T00:00:00.000Z',
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  };
}

function createPendingDoc(id = 'doc-1'): SyncLocalDocument {
  return {
    id,
    ownerUserId: 'u1',
    kind: 'note',
    title: 'Note',
    contentMd: 'hello',
    tags: [],
    sourceUrl: null,
    author: null,
    publishedAt: null,
    clipRule: null,
    wordCount: 5,
    assetHashes: [],
    syncPolicy: 'cloud_sync',
    syncStatus: 'pending_upload',
    baseVersion: 0,
    localRev: 1,
    conflictOf: null,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    deletedAt: null,
  };
}

describe('CoreSyncEngine', () => {
  it('pushes pending documents, pulls updates, and updates status snapshot', async () => {
    let session: SyncSession | null = createSampleSession();
    let pending = [createPendingDoc()];
    let cursor = 0;

    const localStore: SyncLocalStorePort = {
      getAuthSession: () => session,
      setAuthSession: (next) => {
        session = next;
      },
      getCachedSiteSpecs: () => ({ version: 'v1', specs: [] }),
      setCachedSiteSpecs: vi.fn(),
      getPendingUploadDocs: () => pending,
      getPendingRevokeDocs: () => [],
      getDocument: (id) => pending.find((d) => d.id === id) ?? null,
      markDocSynced: vi.fn((id) => {
        pending = pending.filter((d) => d.id !== id);
        return true;
      }),
      markDocRevoked: vi.fn(() => true),
      recordConflictCopy: vi.fn(),
      applyRemoteDocument: vi.fn((remote: CloudDocument) => ({
        doc: {
          ...createPendingDoc(remote.id),
          syncStatus: 'synced' as const,
          baseVersion: remote.version,
        },
      })),
      getSyncCursor: () => cursor,
      setSyncCursor: (next) => {
        cursor = next;
      },
    };

    const blobStore: SyncBlobStorePort = {
      has: vi.fn(() => Promise.resolve(ok(true))),
      getBlobSize: vi.fn(() => Promise.resolve(null)),
      readBytes: vi.fn(() => Promise.resolve(null)),
      ingestBytes: vi.fn(),
    };

    const cloudClient: SyncCloudClientPort = {
      getSiteSpecs: vi.fn(() => Promise.resolve(ok({ version: 'v1', count: 0, specs: [] }))),
      checkBlobs: vi.fn(() => Promise.resolve(ok({ existing: [], missing: [] }))),
      uploadBlob: vi.fn(() => Promise.resolve(ok(undefined))),
      downloadBlob: vi.fn(),
      pushSync: vi.fn(() =>
        Promise.resolve(
          ok({
            synced: [
              { id: 'doc-1', version: 1, syncSeq: 1, updatedAt: '2026-12-10T00:00:01.000Z' },
            ],
            conflicts: [],
            revoked: [],
            rejected: [],
          }),
        ),
      ),
      pullSync: vi.fn(() =>
        Promise.resolve(
          ok({
            docs: [],
            nextCursor: 1,
            hasMore: false,
          }),
        ),
      ),
    };

    const engine = new CoreSyncEngine({
      localStore,
      blobStore,
      cloudClient,
      logger: createNoopLogger(),
      clock: { nowIso: () => '2026-12-10T00:00:02.000Z', nowMs: () => 1000 },
    });

    const summary = await engine.syncNow('manual');
    expect(summary).toEqual({
      status: 'ok',
      synced: 1,
      pulled: 0,
      conflicts: 0,
      revoked: 0,
      rejected: 0,
    });
    expect(engine.getStatus()).toEqual({
      state: 'idle',
      lastSyncedAt: '2026-12-10T00:00:02.000Z',
      lastError: null,
      lastErrorCode: null,
      pendingCount: 0,
    });
  });

  it('clears expired auth session on UNAUTHORIZED', async () => {
    let session: SyncSession | null = createSampleSession();
    const setAuthSession = vi.fn((next: SyncSession | null) => {
      session = next;
    });

    const localStore: SyncLocalStorePort = {
      getAuthSession: () => session,
      setAuthSession,
      getCachedSiteSpecs: () => null,
      setCachedSiteSpecs: vi.fn(),
      getPendingUploadDocs: () => [],
      getPendingRevokeDocs: () => [],
      getDocument: () => null,
      markDocSynced: () => true,
      markDocRevoked: () => true,
      recordConflictCopy: vi.fn(),
      applyRemoteDocument: vi.fn(),
      getSyncCursor: () => 0,
      setSyncCursor: vi.fn(),
    };

    const blobStore: SyncBlobStorePort = {
      has: vi.fn(() => Promise.resolve(ok(true))),
      getBlobSize: vi.fn(() => Promise.resolve(null)),
      readBytes: vi.fn(() => Promise.resolve(null)),
      ingestBytes: vi.fn(),
    };

    const cloudClient: SyncCloudClientPort = {
      getSiteSpecs: vi.fn(() =>
        Promise.resolve(err(createAppError('UNAUTHORIZED', 'Token expired', { retryable: false }))),
      ),
      checkBlobs: vi.fn(),
      uploadBlob: vi.fn(),
      downloadBlob: vi.fn(),
      pushSync: vi.fn(),
      pullSync: vi.fn(),
    };

    const engine = new CoreSyncEngine({
      localStore,
      blobStore,
      cloudClient,
      logger: createNoopLogger(),
    });

    const res = await engine.syncNow('poll');
    expect(res.status).toBe('unauthenticated');
    expect(res.errorCode).toBe('UNAUTHORIZED');
    expect(res.error).toBe('Token expired');
    expect(engine.getStatus().lastErrorCode).toBe('UNAUTHORIZED');
    expect(setAuthSession).toHaveBeenCalledWith(null);
    expect(session).toBeNull();
  });

  it('skips blobs exceeding maxCloudBlobBytes while still syncing document metadata and smaller assets', async () => {
    const session = createSampleSession();
    const smallHash = 'a'.repeat(64);
    const largeVideoHash = 'b'.repeat(64);
    let pending: SyncLocalDocument[] = [
      {
        ...createPendingDoc('doc-video'),
        kind: 'video_note',
        assetHashes: [smallHash, largeVideoHash],
        contentMd: `![thumb](clipopo-blob://${smallHash})\n\n[video](clipopo-blob://${largeVideoHash})`,
      },
    ];

    const localStore: SyncLocalStorePort = {
      getAuthSession: () => session,
      setAuthSession: vi.fn(),
      getCachedSiteSpecs: () => ({ version: 'v1', specs: [] }),
      setCachedSiteSpecs: vi.fn(),
      getPendingUploadDocs: () => pending,
      getPendingRevokeDocs: () => [],
      getDocument: (id) => pending.find((d) => d.id === id) ?? null,
      markDocSynced: vi.fn((id) => {
        pending = pending.filter((d) => d.id !== id);
        return true;
      }),
      markDocRevoked: vi.fn(() => true),
      recordConflictCopy: vi.fn(),
      applyRemoteDocument: vi.fn(),
      getSyncCursor: () => 0,
      setSyncCursor: vi.fn(),
    };

    const readBytes = vi.fn((hash: string) =>
      Promise.resolve(
        hash === smallHash ? { data: new Uint8Array([1, 2, 3]), mimeType: 'image/png' } : null,
      ),
    );
    const blobStore: SyncBlobStorePort = {
      has: vi.fn(() => Promise.resolve(ok(true))),
      getBlobSize: vi.fn((hash) => Promise.resolve(hash === largeVideoHash ? 100 : 3)),
      readBytes,
      ingestBytes: vi.fn(),
    };

    const checkBlobs = vi.fn((_s: SyncSession, hashes: readonly string[]) =>
      Promise.resolve(ok({ existing: [], missing: [...hashes] })),
    );
    const uploadBlob = vi.fn(() => Promise.resolve(ok(undefined)));
    const cloudClient: SyncCloudClientPort = {
      getSiteSpecs: vi.fn(() => Promise.resolve(ok({ version: 'v1', count: 0, specs: [] }))),
      checkBlobs,
      uploadBlob,
      downloadBlob: vi.fn(),
      pushSync: vi.fn(() =>
        Promise.resolve(
          ok({
            synced: [
              { id: 'doc-video', version: 1, syncSeq: 1, updatedAt: '2026-12-10T00:00:01Z' },
            ],
            conflicts: [],
            revoked: [],
            rejected: [],
          }),
        ),
      ),
      pullSync: vi.fn(() => Promise.resolve(ok({ docs: [], nextCursor: 1, hasMore: false }))),
    };

    const engine = new CoreSyncEngine({
      localStore,
      blobStore,
      cloudClient,
      logger: createNoopLogger(),
      maxCloudBlobBytes: 16,
    });

    const summary = await engine.syncNow('test');
    expect(summary.status).toBe('ok');
    expect(summary.synced).toBe(1);
    expect(checkBlobs).toHaveBeenCalledWith(session, [smallHash]);
    expect(readBytes).toHaveBeenCalledTimes(1);
    expect(readBytes).toHaveBeenCalledWith(smallHash);
    expect(uploadBlob).toHaveBeenCalledTimes(1);
    expect(uploadBlob).toHaveBeenCalledWith(
      session,
      smallHash,
      new Uint8Array([1, 2, 3]),
      'image/png',
    );
  });

  it('chunks large pending docs/blobs into bounded batches and records rejected docs', async () => {
    const session = createSampleSession();
    const totalDocs = 105;
    const totalHashes = 205;
    const allHashes = Array.from({ length: totalHashes }, (_, i) =>
      i.toString(16).padStart(64, '0'),
    );
    let pending: SyncLocalDocument[] = Array.from({ length: totalDocs }, (_, idx) => {
      const slice = idx === 0 ? allHashes : [allHashes[idx]!];
      return {
        ...createPendingDoc(`doc-${idx}`),
        assetHashes: slice,
      };
    });

    const localStore: SyncLocalStorePort = {
      getAuthSession: () => session,
      setAuthSession: vi.fn(),
      getCachedSiteSpecs: () => ({ version: 'v1', specs: [] }),
      setCachedSiteSpecs: vi.fn(),
      getPendingUploadDocs: () => pending,
      getPendingRevokeDocs: () => [],
      getDocument: (id) => pending.find((d) => d.id === id) ?? null,
      markDocSynced: vi.fn((id) => {
        pending = pending.filter((d) => d.id !== id);
        return true;
      }),
      markDocRevoked: vi.fn(() => true),
      recordConflictCopy: vi.fn(),
      applyRemoteDocument: vi.fn(),
      getSyncCursor: () => 0,
      setSyncCursor: vi.fn(),
    };

    const blobStore: SyncBlobStorePort = {
      has: vi.fn(() => Promise.resolve(ok(true))),
      getBlobSize: vi.fn(() => Promise.resolve(10)),
      readBytes: vi.fn(() => Promise.resolve(null)),
      ingestBytes: vi.fn(),
    };

    const checkBatchSizes: number[] = [];
    const pushBatchSizes: number[] = [];
    const mutationIds: string[] = [];

    const cloudClient: SyncCloudClientPort = {
      getSiteSpecs: vi.fn(() => Promise.resolve(ok({ version: 'v1', count: 0, specs: [] }))),
      checkBlobs: vi.fn((_s: SyncSession, hashes: readonly string[]) => {
        checkBatchSizes.push(hashes.length);
        return Promise.resolve(ok({ existing: [...hashes], missing: [] }));
      }),
      uploadBlob: vi.fn(() => Promise.resolve(ok(undefined))),
      downloadBlob: vi.fn(),
      pushSync: vi.fn((_s: SyncSession, body: SyncPushRequest) => {
        pushBatchSizes.push(body.docs.length);
        for (const d of body.docs) {
          if (d.clientMutationId) {
            mutationIds.push(d.clientMutationId);
          }
        }
        const isFirstBatch = pushBatchSizes.length === 1;
        const rejectedDoc = isFirstBatch ? body.docs[body.docs.length - 1] : undefined;
        const syncedDocs = isFirstBatch ? body.docs.slice(0, -1) : body.docs;
        return Promise.resolve(
          ok({
            synced: syncedDocs.map((d, i) => ({
              id: d.id,
              version: 1,
              syncSeq: i + 1,
              updatedAt: '2026-12-10T00:00:01Z',
            })),
            conflicts: [],
            revoked: [],
            rejected: rejectedDoc
              ? [
                  {
                    id: rejectedDoc.id,
                    reason: 'INVALID_BASE_VERSION' as const,
                    message: 'missing doc',
                  },
                ]
              : [],
          }),
        );
      }),
      pullSync: vi.fn(() => Promise.resolve(ok({ docs: [], nextCursor: 1, hasMore: false }))),
    };

    const engine = new CoreSyncEngine({
      localStore,
      blobStore,
      cloudClient,
      logger: createNoopLogger(),
    });

    const summary = await engine.syncNow('bulk');
    expect(summary.status).toBe('ok');
    expect(summary.synced).toBe(totalDocs - 1);
    expect(summary.rejected).toBe(1);
    expect(pushBatchSizes).toEqual([50, 50, 5]);
    expect(Math.max(...checkBatchSizes)).toBeLessThanOrEqual(BLOB_CHECK_MAX_HASHES);
    expect(mutationIds).toHaveLength(totalDocs);
    expect(mutationIds[0]).toBe('d1:doc-0:1');
  });

  it('pushes mediaManifest and includes manifest blob hashes in blob check/upload', async () => {
    const session = createSampleSession();
    const posterHash = 'c'.repeat(64);
    let pending: SyncLocalDocument[] = [
      {
        ...createPendingDoc('doc-rich'),
        kind: 'article_clip',
        assetHashes: [],
        mediaManifest: [
          {
            id: 'm1',
            kind: 'video',
            sourceUrl: 'https://cdn.example.com/demo.mp4',
            posterUrl: 'https://cdn.example.com/poster.jpg',
            posterBlobHash: posterHash,
            blobHash: null,
            status: 'remote_only',
          },
        ],
        contentMd: '![Demo](media://m1)',
      },
    ];

    const localStore: SyncLocalStorePort = {
      getAuthSession: () => session,
      setAuthSession: vi.fn(),
      getCachedSiteSpecs: () => ({ version: 'v1', specs: [] }),
      setCachedSiteSpecs: vi.fn(),
      getPendingUploadDocs: () => pending,
      getPendingRevokeDocs: () => [],
      getDocument: (id) => pending.find((d) => d.id === id) ?? null,
      markDocSynced: vi.fn((id) => {
        pending = pending.filter((d) => d.id !== id);
        return true;
      }),
      markDocRevoked: vi.fn(() => true),
      recordConflictCopy: vi.fn(),
      applyRemoteDocument: vi.fn(),
      getSyncCursor: () => 0,
      setSyncCursor: vi.fn(),
    };

    const blobStore: SyncBlobStorePort = {
      has: vi.fn(() => Promise.resolve(ok(true))),
      getBlobSize: vi.fn(() => Promise.resolve(4)),
      readBytes: vi.fn(() =>
        Promise.resolve({ data: new Uint8Array([1, 2, 3, 4]), mimeType: 'image/jpeg' }),
      ),
      ingestBytes: vi.fn(),
    };

    const checkBlobs = vi.fn((_s: SyncSession, hashes: readonly string[]) =>
      Promise.resolve(ok({ existing: [], missing: [...hashes] })),
    );
    const uploadBlob = vi.fn(() => Promise.resolve(ok(undefined)));
    const pushedPayloads: SyncPushRequest[] = [];
    const cloudClient: SyncCloudClientPort = {
      getSiteSpecs: vi.fn(() => Promise.resolve(ok({ version: 'v1', count: 0, specs: [] }))),
      checkBlobs,
      uploadBlob,
      downloadBlob: vi.fn(),
      pushSync: vi.fn((_s: SyncSession, body: SyncPushRequest) => {
        pushedPayloads.push(body);
        return Promise.resolve(
          ok({
            synced: [{ id: 'doc-rich', version: 1, syncSeq: 1, updatedAt: '2026-12-15T00:00:01Z' }],
            conflicts: [],
            revoked: [],
            rejected: [],
          }),
        );
      }),
      pullSync: vi.fn(() => Promise.resolve(ok({ docs: [], nextCursor: 1, hasMore: false }))),
    };

    const engine = new CoreSyncEngine({
      localStore,
      blobStore,
      cloudClient,
      logger: createNoopLogger(),
    });

    const summary = await engine.syncNow('rich-media');
    expect(summary.synced).toBe(1);
    expect(checkBlobs).toHaveBeenCalledWith(session, [posterHash]);
    expect(uploadBlob).toHaveBeenCalledWith(
      session,
      posterHash,
      new Uint8Array([1, 2, 3, 4]),
      'image/jpeg',
    );
    expect(pushedPayloads[0]?.docs[0]?.mediaManifest?.[0]?.posterBlobHash).toBe(posterHash);
  });
});
