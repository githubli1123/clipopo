import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CloudDocument } from '@clipopo/shared';
import { describe, expect, it } from 'vitest';
import { TestLocalStore } from './test-local-store.js';
import { deleteLegacyLocalDocumentsByIds, listLegacyLocalDocuments } from './local-store-legacy.js';
import type { DesktopAuthSession } from './types.js';

const now = '2026-12-09T10:00:00.000Z';
const videoUrl = 'https://cdn.example.org/clip.mp4';
const hash = 'a'.repeat(64);
const posterHash = 'f'.repeat(64);

function session(userId = 'alice', serverUrl = 'https://clip.example'): DesktopAuthSession {
  return {
    serverUrl,
    accessToken: 'test',
    user: { id: userId, email: userId + '@example.org', createdAt: now },
    device: {
      id: 'laptop',
      userId,
      name: 'Laptop',
      platform: 'desktop_mac',
      lastSeenAt: now,
      createdAt: now,
    },
  };
}

function cloud(overrides: Partial<CloudDocument> = {}): CloudDocument {
  return {
    id: 'same',
    userId: 'alice',
    kind: 'note',
    title: 'cloud title',
    contentMd: 'cloud v2',
    tags: [],
    folderPath: '目录/文章/视频',
    sourceUrl: null,
    author: null,
    publishedAt: null,
    clipRule: null,
    wordCount: 7,
    assetHashes: [posterHash],
    mediaManifest: [
      {
        id: 'm1',
        kind: 'video',
        sourceUrl: videoUrl,
        status: 'remote_only',
        posterBlobHash: posterHash,
        blobHash: null,
      },
    ],
    version: 2,
    syncSeq: 8,
    hasPreviousSnapshot: true,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

function open(path = ':memory:') {
  const store = new TestLocalStore(path);
  store.setAuthSession(session());
  return store;
}

describe('Desktop cloud cache', () => {
  it('orders writes by syncSeq, updates FTS and preserves one cached row without making copies', () => {
    const store = open();
    try {
      const initial = store.applyRemoteDocument(cloud());
      expect(initial.applied).toBe(true);
      expect(initial.doc).toMatchObject({
        baseVersion: 2,
        syncSeq: 8,
        hasPreviousSnapshot: true,
        localRev: 1,
      });
      expect(store.listDocumentSummaries({ query: 'cloud' })).toMatchObject([
        { syncSeq: 8, hasPreviousSnapshot: true },
      ]);
      for (const seq of [8, 7]) {
        expect(
          store.applyRemoteDocument(cloud({ syncSeq: seq, version: 9, title: 'stale' })),
        ).toEqual({ ...initial, applied: false });
      }
      const edited = store.applyRemoteDocument(
        cloud({ syncSeq: 10, title: 'fresh', contentMd: 'new text', hasPreviousSnapshot: false }),
      );
      expect(edited.doc).toMatchObject({ syncSeq: 10, localRev: 2, hasPreviousSnapshot: false });
      expect(store.listDocumentSummaries({ query: 'cloud' })).toEqual([]);
      expect(store.listDocumentSummaries({ query: 'fresh' })).toHaveLength(1);
      expect(store.listDocuments()).toHaveLength(1);
      expect(() => store.updateDocument('same', { title: 'local draft' })).toThrow('云端文档');
      expect(store.softDeleteDocument('same')).toBeNull();
    } finally {
      store.close();
    }
  });

  it('isolates equal IDs across accounts and servers, including background responses after logout', () => {
    const store = open();
    try {
      store.applyRemoteDocument(cloud());
      store.setAuthSession(session('bob'));
      expect(() => store.applyRemoteDocument(cloud(), 'alice')).toThrow('workspace');
      expect(() => store.applyRemoteDocument(cloud(), 'bob')).toThrow('workspace');
      expect(store.getDocument('same')).toBeNull();
      store.applyRemoteDocument(cloud({ userId: 'bob', title: 'bob only' }));
      store.setAuthSession(session('alice', 'https://alt.example'));
      expect(store.getDocument('same')).toBeNull();
      store.applyRemoteDocument(cloud({ title: 'alternate only' }));
      store.setAuthSession(session('alice', 'https://clip.example/'));
      expect(store.getDocument('same')?.title).toBe('cloud title');
      expect(store.listDocumentSummaries({ query: 'only' })).toEqual([]);
      store.setAuthSession(null);
      expect(() => store.applyRemoteDocument(cloud())).toThrow('workspace');
      expect(store.getCloudDocument('same')).toBeNull();
    } finally {
      store.close();
    }
  });

  it('retains private and unsent rows for explicit export only when their cloud ID reappears', () => {
    const store = open();
    try {
      store.createDocument({
        id: 'same',
        kind: 'note',
        title: 'private copy',
        contentMd: 'secret',
      });
      expect(store.getCloudDocument('same')).toBeNull();
      store.applyRemoteDocument(cloud());
      expect(store.getDocument('same')?.contentMd).toBe('cloud v2');
      expect(store.listDocuments()).toHaveLength(1);
      expect(store.listDocumentSummaries({ query: 'secret' })).toEqual([]);
      expect(listLegacyLocalDocuments(store)).toMatchObject([{ contentMd: 'secret' }]);
      store.setAuthSession(session('bob'));
      expect(listLegacyLocalDocuments(store)).toEqual([]);
      expect(deleteLegacyLocalDocumentsByIds(store, ['same'])).toBe(0);
      store.setAuthSession(session());
      expect(deleteLegacyLocalDocumentsByIds(store, ['same'])).toBe(1);
      expect(store.getDocument('same')?.contentMd).toBe('cloud v2');
    } finally {
      store.close();
    }
  });

  it('shows only cloud deletions within 30 days, retains assets until expiration and restores on a newer write', () => {
    const store = open();
    try {
      const deletedAt = new Date(Date.now() - 29 * 86_400_000).toISOString();
      store.applyRemoteDocument(cloud({ deletedAt }));
      store.rememberLocalMedia('same', 'm1', videoUrl, hash);
      expect(store.listDocumentSummaries()).toEqual([]);
      expect(store.listDocumentSummaries({ deletedOnly: true })).toMatchObject([
        { id: 'same', deletedAt },
      ]);
      expect(store.getReferencedBlobHashesAllAccounts()).toEqual(new Set([hash, posterHash]));
      store.applyRemoteDocument(cloud({ syncSeq: 9, deletedAt: null }));
      expect(store.listDocumentSummaries()).toHaveLength(1);
      expect(store.listDocumentSummaries({ deletedOnly: true })).toEqual([]);
      expect(store.getDocument('same')?.mediaManifest[0]?.blobHash).toBe(hash);
      store.applyRemoteDocument(
        cloud({ syncSeq: 10, deletedAt: new Date(Date.now() - 30 * 86_400_000).toISOString() }),
      );
      expect(store.listDocumentSummaries({ deletedOnly: true })).toEqual([]);
      expect(store.getReferencedBlobHashesAllAccounts().size).toBe(0);
    } finally {
      store.close();
    }
  });

  it('keeps a failed cover visible even when the video itself plays locally', () => {
    const store = open();
    try {
      const video = cloud().mediaManifest![0]!;
      store.applyRemoteDocument(
        cloud({
          assetHashes: [],
          mediaManifest: [{ ...video, posterBlobHash: null, archiveState: 'failed' }],
        }),
      );
      store.rememberLocalMedia('same', 'm1', videoUrl, hash);
      expect(store.getDocument('same')?.mediaManifest[0]).toMatchObject({
        blobHash: hash,
        status: 'local',
        archiveState: 'failed',
      });
    } finally {
      store.close();
    }
  });

  it('persists large video mappings locally without polluting cloud refs or other media slots', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'clipopo-local-media-'));
    const dbPath = join(workDir, 'clipopo.db');
    let store = open(dbPath);
    try {
      store.applyRemoteDocument(cloud());
      store.rememberLocalMedia('same', 'm1', videoUrl, hash);
      store.close();
      store = new TestLocalStore(dbPath);
      const local = store.getDocument('same')!;
      expect(local.mediaManifest[0]).toMatchObject({
        blobHash: hash,
        status: 'local',
        archiveState: 'archived',
        posterBlobHash: posterHash,
      });
      expect(local.assetHashes).toContain(hash);
      expect(store.listDocuments()[0]).toEqual(local);
      expect(store.applyRemoteDocument(cloud({ syncSeq: 9 })).doc.mediaManifest[0]?.blobHash).toBe(
        hash,
      );
      expect(store.getCloudDocument('same')!.mediaManifest[0]).toMatchObject({
        blobHash: null,
        status: 'remote_only',
      });
      expect(store.getCloudDocument('same')!.assetHashes).toEqual([posterHash]);
      expect(store.isBlobReferencedByCloudSyncDoc(hash)).toBe(false);
      expect(store.isBlobReferencedByCloudSyncDoc(posterHash)).toBe(true);
      expect(store.listCloudSyncDocsWithAssets()[0]?.mediaManifest[0]?.blobHash).toBeNull();
      store.setAuthSession(session('bob'));
      store.applyRemoteDocument(cloud({ userId: 'bob' }));
      expect(store.getDocument('same')?.mediaManifest[0]?.blobHash).toBeNull();
      store.setAuthSession(session());
      const replacement = {
        ...cloud().mediaManifest![0]!,
        sourceUrl: 'https://cdn.example.org/other.mp4',
      };
      expect(
        store.applyRemoteDocument(cloud({ syncSeq: 10, mediaManifest: [replacement] })).doc
          .mediaManifest[0]?.blobHash,
      ).toBeNull();
      store.rememberLocalMedia('same', 'm1', replacement.sourceUrl, hash);
      store.rememberLocalMedia('same', 'm1', replacement.sourceUrl, null);
      expect(store.getDocument('same')?.mediaManifest[0]?.blobHash).toBeNull();
      expect(store.getReferencedBlobHashesAllAccounts().has(hash)).toBe(false);
    } finally {
      store.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
