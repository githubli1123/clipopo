import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, describe, expect, it } from 'vitest';
import { TestLocalStore } from '../db/test-local-store.js';
import type { DesktopAuthSession } from '../db/types.js';
import {
  DEFAULT_BLOB_GC_GRACE_MS,
  reclaimUnreferencedBlobsNow,
  runLocalBlobGc,
} from './blob-gc.js';
import { CasBlobStore, toByteStream } from './cas-blob-store.js';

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

function createSession(userId: string): DesktopAuthSession {
  return {
    serverUrl: 'http://127.0.0.1:8787',
    accessToken: `tok-${userId}`,
    user: { id: userId, email: `${userId}@example.com`, createdAt: '2026-12-10T00:00:00.000Z' },
    device: {
      id: `dev-${userId}`,
      userId,
      name: 'Win',
      platform: 'desktop_win',
      lastSeenAt: '2026-12-10T00:00:00.000Z',
      createdAt: '2026-12-10T00:00:00.000Z',
    },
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

describe('runLocalBlobGc', () => {
  it('protects blobs referenced by another account while removing expired and orphan blobs past grace period', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-gc-'));
    tempDirs.push(dir);
    const store = new TestLocalStore(join(dir, 'clipopo.db'));
    const cas = new CasBlobStore(join(dir, 'blobs'), store);
    const logger = createNoopLogger();

    try {
      const aBlob = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: toByteStream(new Uint8Array([1, 1, 1, 1])),
      });
      const deletedBlob = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'video/mp4',
        stream: toByteStream(new Uint8Array([2, 2, 2, 2, 2, 2])),
      });
      const orphanBlob = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/jpeg',
        stream: toByteStream(new Uint8Array([3, 3, 3])),
      });
      if (!aBlob.ok || !deletedBlob.ok || !orphanBlob.ok) {
        throw new Error('ingest failed');
      }

      store.setAuthSession(createSession('user-a'));
      store.createDocument({
        id: 'doc-a',
        kind: 'note',
        title: 'User A Active Doc',
        contentMd: `![img](clipopo-blob://${aBlob.value.hash})`,
      });
      store.createDocument({
        id: 'doc-deleted',
        kind: 'video_note',
        title: 'Deleted Video Note',
        contentMd: '',
        assetHashes: [deletedBlob.value.hash],
      });
      store.softDeleteDocument('doc-deleted', new Date(Date.now() - 31 * 86_400_000).toISOString());

      // Switch active account to User B — User A's active blob must still stay protected
      store.setAuthSession(createSession('user-b'));

      // Within grace period: recent orphans are skipped
      const duringGrace = await runLocalBlobGc({
        localStore: store,
        casStore: cas,
        logger,
        gracePeriodMs: DEFAULT_BLOB_GC_GRACE_MS,
        nowMs: Date.now() + 60_000,
      });
      expect(duringGrace).toEqual({
        removedCount: 0,
        freedBytes: 0,
        skippedRecentCount: 2,
      });

      // Past grace period (or gracePeriodMs=0 manual cleanup): deleted & orphan blobs are removed, user-a blob kept
      const pastGrace = await runLocalBlobGc({
        localStore: store,
        casStore: cas,
        logger,
        gracePeriodMs: DEFAULT_BLOB_GC_GRACE_MS,
        nowMs: Date.now() + DEFAULT_BLOB_GC_GRACE_MS + 60_000,
      });
      expect(pastGrace).toEqual({
        removedCount: 2,
        freedBytes: 9,
        skippedRecentCount: 0,
      });

      expect(await cas.has(aBlob.value.hash)).toEqual({ ok: true, value: true });
      expect(await cas.has(deletedBlob.value.hash)).toEqual({ ok: true, value: false });
      expect(await cas.has(orphanBlob.value.hash)).toEqual({ ok: true, value: false });
    } finally {
      store.close();
    }
  });

  it('reclaims unreferenced blobs immediately while protecting active references', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-reclaim-'));
    tempDirs.push(dir);
    const store = new TestLocalStore(join(dir, 'clipopo.db'));
    const cas = new CasBlobStore(join(dir, 'blobs'), store);
    const logger = createNoopLogger();
    try {
      const kept = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'video/mp4',
        stream: toByteStream(new Uint8Array([9, 9, 9])),
      });
      const dropped = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'video/mp4',
        stream: toByteStream(new Uint8Array([8, 8, 8])),
      });
      if (!kept.ok || !dropped.ok) throw new Error('ingest failed');

      store.createDocument({
        id: 'doc-keep',
        kind: 'video_note',
        title: 'Keep',
        contentMd: '',
        assetHashes: [kept.value.hash],
      });

      const removed = await reclaimUnreferencedBlobsNow({
        localStore: store,
        casStore: cas,
        logger,
        hashes: [kept.value.hash, dropped.value.hash, null],
      });
      expect(removed).toBe(1);
      expect(await cas.has(kept.value.hash)).toEqual({ ok: true, value: true });
      expect(await cas.has(dropped.value.hash)).toEqual({ ok: true, value: false });
    } finally {
      store.close();
    }
  });

  it('sweeps stale CAS .tmp-* files while preserving fresh in-flight temp files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-tmp-gc-'));
    tempDirs.push(dir);
    const blobsDir = join(dir, 'blobs');
    const store = new TestLocalStore(join(dir, 'clipopo.db'));
    const cas = new CasBlobStore(blobsDir, store);
    const logger = createNoopLogger();
    try {
      await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'text/plain',
        stream: toByteStream(new Uint8Array([1, 2, 3])),
      });
      const nowMs = Date.now();
      const staleTmp = join(blobsDir, '.tmp-stale-1');
      const freshTmp = join(blobsDir, '.tmp-fresh-2');
      writeFileSync(staleTmp, 'old-partial');
      writeFileSync(freshTmp, 'active-partial');
      const twoHoursAgo = new Date(nowMs - 2 * 60 * 60 * 1000);
      utimesSync(staleTmp, twoHoursAgo, twoHoursAgo);

      const res = await runLocalBlobGc({
        localStore: store,
        casStore: cas,
        logger,
        gracePeriodMs: DEFAULT_BLOB_GC_GRACE_MS,
        nowMs,
      });
      expect(res.removedTempCount).toBe(1);
      expect(res.freedTempBytes).toBe(11);
      expect(existsSync(staleTmp)).toBe(false);
      expect(existsSync(freshTmp)).toBe(true);
    } finally {
      store.close();
    }
  });
});
