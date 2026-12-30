import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { createAppError, err, ok, type BlobHash } from '@clipopo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestLocalStore } from '../db/test-local-store.js';
import type { DesktopAuthSession } from '../db/types.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
import { CasBlobStore } from './cas-blob-store.js';
import { CloudBlobResolver } from './cloud-blob-resolver.js';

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

function createSession(userId: string, serverUrl = 'http://127.0.0.1:8788'): DesktopAuthSession {
  return {
    serverUrl,
    accessToken: `${userId}-token`,
    user: { id: userId, email: `${userId}@example.com`, createdAt: '2026-12-14T00:00:00.000Z' },
    device: {
      id: 'dev-1',
      userId,
      name: 'PC',
      platform: 'desktop_win',
      lastSeenAt: '2026-12-14T00:00:00.000Z',
      createdAt: '2026-12-14T00:00:00.000Z',
    },
  };
}

function seedCloudDocument(store: TestLocalStore, id: string, hashes: string[]) {
  const now = '2026-12-14T00:00:00.000Z';
  store.applyRemoteDocument({
    id,
    userId: store.getAuthSession()!.user.id,
    kind: 'article_clip',
    title: 'Cloud',
    contentMd: hashes.map((hash) => `![img](blob://${hash})`).join(' '),
    tags: [],
    sourceUrl: null,
    author: null,
    publishedAt: null,
    clipRule: null,
    wordCount: 0,
    assetHashes: hashes,
    version: 1,
    syncSeq: 1,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
}

function sha256(bytes: Uint8Array): BlobHash {
  return createHash('sha256').update(bytes).digest('hex') as BlobHash;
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

function setupResolver(downloadBlobImpl: CloudApiClient['downloadBlob'], nowFn?: () => number) {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-resolver-'));
  tempDirs.push(dir);
  const localStore = new TestLocalStore(join(dir, 'clipopo.db'));
  const casStore = new CasBlobStore(join(dir, 'blobs'), localStore);
  const logger = createNoopLogger();
  const downloadBlob = vi.fn(downloadBlobImpl);
  const resolver = new CloudBlobResolver(
    {
      localStore,
      casStore,
      cloudClient: { downloadBlob } as unknown as CloudApiClient,
      logger,
    },
    { now: nowFn },
  );
  return { localStore, casStore, resolver, downloadBlob };
}

describe('CloudBlobResolver', () => {
  it('enforces strict cloud_sync ownership and unauthenticated checks before touching cloud', async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const hash = sha256(payload);
    const { localStore, resolver, downloadBlob } = setupResolver(() =>
      Promise.resolve(ok({ data: payload, mimeType: 'image/png' })),
    );

    try {
      expect(await resolver.ensureLocal(hash)).toEqual({
        ok: false,
        reason: 'unauthenticated',
        retryable: false,
        status: 404,
        message: 'Unauthenticated',
      });
      expect(downloadBlob).not.toHaveBeenCalled();

      localStore.setAuthSession(createSession('u1'));
      expect(await resolver.ensureLocal(hash)).toEqual({
        ok: false,
        reason: 'not_cloud_sync_referenced',
        retryable: false,
        status: 404,
        message: 'Blob not referenced by cloud_sync document',
      });
      expect(downloadBlob).not.toHaveBeenCalled();

      localStore.createDocument({
        id: 'local-doc',
        kind: 'note',
        title: 'Local Only',
        contentMd: `![img](blob://${hash})`,
        assetHashes: [hash],
        syncPolicy: 'local_only',
      });
      expect(await resolver.ensureLocal(hash)).toEqual({
        ok: false,
        reason: 'not_cloud_sync_referenced',
        retryable: false,
        status: 404,
        message: 'Blob not referenced by cloud_sync document',
      });
      expect(downloadBlob).not.toHaveBeenCalled();
    } finally {
      localStore.close();
    }
  });

  it('deduplicates concurrent in-flight fetches for the same hash (single-flight)', async () => {
    const payload = new Uint8Array([9, 8, 7, 6]);
    const hash = sha256(payload);
    let resolveDownload!: (
      res: ReturnType<CloudApiClient['downloadBlob']> extends Promise<infer U> ? U : never,
    ) => void;

    const { localStore, casStore, resolver, downloadBlob } = setupResolver(
      () =>
        new Promise((resolve) => {
          resolveDownload = resolve;
        }),
    );

    try {
      localStore.setAuthSession(createSession('u1'));
      seedCloudDocument(localStore, 'cloud-doc', [hash]);

      // Both lookups miss before the network response. Filesystem completion order is arbitrary.
      vi.spyOn(casStore, 'getBlobStat').mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      const p1 = resolver.ensureLocal(hash, { source: 'protocol' });
      const p2 = resolver.ensureLocal(hash, { source: 'backfill' });
      await vi.waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));

      resolveDownload(ok({ data: payload, mimeType: 'image/png' }));
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toEqual({ ok: true, source: 'cloud', deduplicated: false });
      expect(r2).toEqual({ ok: true, source: 'cloud', deduplicated: true });
      expect(await casStore.readBytes(hash)).toEqual({ data: payload, mimeType: 'image/png' });
    } finally {
      localStore.close();
    }
  });

  it('applies failure cooldowns, bypasses cooldown on forceRetry, and resets on account switch', async () => {
    const payload = new Uint8Array([5, 4, 3, 2]);
    const hash = sha256(payload);
    let currentMs = 1_000;
    let shouldSucceed = false;

    const { localStore, resolver, downloadBlob } = setupResolver(
      () =>
        Promise.resolve(
          shouldSucceed
            ? ok({ data: payload, mimeType: 'image/png' })
            : err(createAppError('NOT_FOUND', 'Missing remotely', { retryable: false })),
        ),
      () => currentMs,
    );

    try {
      localStore.setAuthSession(createSession('u1'));
      seedCloudDocument(localStore, 'cloud-doc-1', [hash]);

      const first = await resolver.ensureLocal(hash);
      expect(first.ok).toBe(false);
      if (!first.ok) {
        expect(first.reason).toBe('remote_not_found');
        expect(first.status).toBe(404);
      }
      expect(downloadBlob).toHaveBeenCalledTimes(1);

      currentMs += 1_000;
      const cooled = await resolver.ensureLocal(hash);
      expect(cooled.ok).toBe(false);
      if (!cooled.ok) {
        expect(cooled.reason).toBe('cooldown_active');
      }
      expect(downloadBlob).toHaveBeenCalledTimes(1);

      // Account switch clears cooldown immediately
      localStore.setAuthSession(createSession('u2'));
      seedCloudDocument(localStore, 'cloud-doc-2', [hash]);
      const switched = await resolver.ensureLocal(hash);
      expect(switched.ok).toBe(false);
      expect(downloadBlob).toHaveBeenCalledTimes(2);

      // forceRetry bypasses cooldown
      shouldSucceed = true;
      const retried = await resolver.ensureLocal(hash, { forceRetry: true });
      expect(retried).toEqual({ ok: true, source: 'cloud', deduplicated: false });
      expect(downloadBlob).toHaveBeenCalledTimes(3);
    } finally {
      localStore.close();
    }
  });

  it('backfills missing cloud_sync blobs within limit and refreshes affected document mirrors once', async () => {
    const b1 = new Uint8Array([1, 1, 1]);
    const b2 = new Uint8Array([2, 2, 2]);
    const bLocal = new Uint8Array([3, 3, 3]);
    const h1 = sha256(b1);
    const h2 = sha256(b2);
    const hLocal = sha256(bLocal);

    const { localStore, casStore, resolver, downloadBlob } = setupResolver((_session, hash) => {
      if (hash === h1) return Promise.resolve(ok({ data: b1, mimeType: 'image/png' }));
      if (hash === h2) return Promise.resolve(ok({ data: b2, mimeType: 'image/jpeg' }));
      return Promise.resolve(err(createAppError('NOT_FOUND', 'nope', { retryable: false })));
    });

    try {
      localStore.setAuthSession(createSession('u1'));
      seedCloudDocument(localStore, 'doc-c1', [h1, h2]);
      localStore.createDocument({
        id: 'doc-l1',
        kind: 'note',
        title: 'Local 1',
        contentMd: `![priv](blob://${hLocal})`,
        assetHashes: [hLocal],
        syncPolicy: 'local_only',
      });

      const onDocRecovered = vi.fn(() => Promise.resolve());
      const summary = await resolver.backfillMissingBlobs({ limit: 10, onDocRecovered });

      expect(summary).toEqual({
        scannedDocs: 1,
        missingFound: 2,
        attempted: 2,
        recovered: 2,
        skippedCooldown: 0,
        failed: 0,
        mirroredDocs: 1,
      });
      expect(downloadBlob).toHaveBeenCalledTimes(2);
      expect(onDocRecovered).toHaveBeenCalledTimes(1);
      expect(await casStore.readBytes(h1)).toEqual({ data: b1, mimeType: 'image/png' });
      expect(await casStore.readBytes(h2)).toEqual({ data: b2, mimeType: 'image/jpeg' });
    } finally {
      localStore.close();
    }
  });
});
