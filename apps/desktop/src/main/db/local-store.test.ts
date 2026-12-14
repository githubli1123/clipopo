import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CloudDocument } from '@clipopo/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalStore } from './local-store.js';
import type { DesktopAuthSession } from './types.js';

function makeSession(
  userId: string,
  email: string,
  serverUrl = 'http://127.0.0.1:8787',
): DesktopAuthSession {
  return {
    serverUrl,
    accessToken: `token-${userId}`,
    user: { id: userId, email, createdAt: '2026-12-09T00:00:00.000Z' },
    device: {
      id: `dev-${userId}`,
      userId,
      name: `device-${userId}`,
      platform: 'desktop_win',
      lastSeenAt: '2026-12-09T00:00:00.000Z',
      createdAt: '2026-12-09T00:00:00.000Z',
    },
  };
}

const tempDirs: string[] = [];

function createTestStore(): LocalStore {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-localstore-'));
  tempDirs.push(dir);
  return new LocalStore(join(dir, 'clipopo.db'));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('LocalStore (node:sqlite)', () => {
  it('performs CRUD, search filtering, and sync policy transitions', () => {
    const store = createTestStore();
    try {
      const doc = store.createDocument({
        id: 'doc-1',
        kind: 'article_clip',
        title: 'WebRTC Architecture',
        contentMd: 'Hello WebRTC world',
        tags: ['network', 'webrtc'],
        sourceUrl: 'https://example.com/webrtc',
      });

      expect(doc.syncPolicy).toBe('inherit');
      expect(doc.syncStatus).toBe('pending_upload');
      expect(store.getPendingUploadDocs()).toHaveLength(1);

      store.markDocSynced('doc-1', 1, '2026-12-09T10:00:00.000Z');
      expect(store.getPendingUploadDocs()).toHaveLength(0);

      const filtered = store.listDocuments({ kind: 'article_clip', query: 'webrtc' });
      expect(filtered).toHaveLength(1);

      const revokedPending = store.setDocumentSyncPolicy('doc-1', 'local_only');
      expect(revokedPending?.syncStatus).toBe('pending_cloud_revoke');
      expect(store.getPendingRevokeDocs()).toHaveLength(1);

      store.markDocRevoked('doc-1');
      const afterRevoke = store.getDocument('doc-1');
      expect(afterRevoke?.syncStatus).toBe('local');
      expect(afterRevoke?.baseVersion).toBe(0);
    } finally {
      store.close();
    }
  });

  it('preserves local edits as conflict copy when remote has newer version', () => {
    const store = createTestStore();
    try {
      store.createDocument({
        id: 'doc-c',
        kind: 'note',
        title: 'My Note',
        contentMd: 'v1 content',
      });
      store.markDocSynced('doc-c', 1, '2026-12-09T10:00:00.000Z');

      store.updateDocument('doc-c', { contentMd: 'local offline edit' });

      const remoteDoc: CloudDocument = {
        id: 'doc-c',
        userId: 'u1',
        kind: 'note',
        title: 'My Note (Remote)',
        contentMd: 'remote edit v2',
        tags: ['synced'],
        sourceUrl: null,
        author: null,
        publishedAt: null,
        clipRule: null,
        wordCount: 14,
        assetHashes: [],
        version: 2,
        syncSeq: 9,
        createdAt: '2026-12-09T09:00:00.000Z',
        updatedAt: '2026-12-09T10:05:00.000Z',
        deletedAt: null,
      };

      const applied = store.applyRemoteDocument(remoteDoc);
      expect(applied.doc.contentMd).toBe('remote edit v2');
      expect(applied.doc.baseVersion).toBe(2);
      expect(applied.conflictDoc?.title).toBe('My Note');
      expect(applied.conflictDoc?.syncPolicy).toBe('local_only');
      expect(applied.conflictDoc?.syncStatus).toBe('conflict');
      expect(applied.conflictDoc?.conflictOf).toBe('doc-c');
    } finally {
      store.close();
    }
  });

  it('persists KV settings across re-open', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-kv-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'clipopo.db');

    const store1 = new LocalStore(dbPath);
    store1.setSyncCursor(42);
    store1.setDefaultSyncPolicy('local_only');
    store1.setMirrorConfig({ enabled: true, targetDir: 'D:\\Obsidian\\Clipopo' });
    store1.close();

    const store2 = new LocalStore(dbPath);
    try {
      expect(store2.getSyncCursor()).toBe(42);
      expect(store2.getDefaultSyncPolicy()).toBe('local_only');
      expect(store2.getMirrorConfig()).toEqual({
        enabled: true,
        targetDir: 'D:\\Obsidian\\Clipopo',
      });
    } finally {
      store2.close();
    }
  });

  it('initializes clean v1 baseline schema idempotently with FTS5 triggers and claiming', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-v1-schema-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'clipopo-v1.db');

    const store1 = new LocalStore(dbPath);
    try {
      const created = store1.createDocument({
        id: 'anon-before-login',
        kind: 'note',
        title: 'Offline Note',
        contentMd: 'Searchable offline body',
      });
      expect(created.ownerUserId).toBeNull();
      expect(created.localRev).toBe(1);

      store1.setSyncCursor(17);
      store1.setAuthSession(makeSession('u-a', 'a@example.com'));
      const claimed = store1.claimUnownedDocuments('u-a');
      expect(claimed).toBe(1);
      expect(store1.getSyncCursor()).toBe(17);
      expect(store1.getDocument('anon-before-login')?.syncStatus).toBe('pending_upload');

      const ftsHits = store1.listDocumentSummaries({ query: 'offline' });
      expect(ftsHits).toHaveLength(1);
      expect(ftsHits[0]?.id).toBe('anon-before-login');
    } finally {
      store1.close();
    }

    // Re-opening must be idempotent and keep PRAGMA user_version = 1
    const store2 = new LocalStore(dbPath);
    try {
      store2.setAuthSession(makeSession('u-a', 'a@example.com'));
      expect(store2.getDocument('anon-before-login')?.title).toBe('Offline Note');
    } finally {
      store2.close();
    }

    const checkDb = new DatabaseSync(dbPath);
    const uv = checkDb.prepare('PRAGMA user_version').get();
    checkDb.close();
    expect(uv?.['user_version']).toBe(1);
  });

  it('isolates documents and cursors across accounts and reconciles inherit policies', () => {
    const store = createTestStore();
    try {
      // Anonymous draft before login
      store.createDocument({ id: 'anon-doc', kind: 'note', title: 'Draft', contentMd: 'body' });

      // User A logs in and claims anonymous doc
      store.setAuthSession(makeSession('user-a', 'a@example.com'));
      store.claimUnownedDocuments('user-a');
      store.setSyncCursor(15);

      const explicitCloud = store.createDocument({
        id: 'a-explicit-cloud',
        kind: 'note',
        title: 'Always Cloud',
        contentMd: 'body',
        syncPolicy: 'cloud_sync',
      });
      const inheritSynced = store.createDocument({
        id: 'a-inherit-synced',
        kind: 'note',
        title: 'Inherit Synced',
        contentMd: 'body',
        syncPolicy: 'inherit',
      });
      store.markDocSynced(inheritSynced.id, 3, '2026-12-09T10:00:00.000Z');

      // Switching default policy to local_only reconciles inherit docs only
      const changed = store.setDefaultSyncPolicy('local_only');
      expect(changed).toBe(2); // anon-doc (pending_upload->local) + a-inherit-synced (synced->pending_cloud_revoke)
      expect(store.getDocument('anon-doc')?.syncStatus).toBe('local');
      expect(store.getDocument('a-inherit-synced')?.syncStatus).toBe('pending_cloud_revoke');
      expect(store.getDocument(explicitCloud.id)?.syncStatus).toBe('pending_upload');

      // Switching back to cloud_sync moves local inherit docs to pending_upload
      store.setDefaultSyncPolicy('cloud_sync');
      expect(store.getDocument('anon-doc')?.syncStatus).toBe('pending_upload');

      // Logout hides User A docs
      store.setAuthSession(null);
      expect(store.listDocuments()).toHaveLength(0);

      // Login as User B sees clean workspace and cursor 0
      store.setAuthSession(makeSession('user-b', 'b@example.com'));
      expect(store.listDocuments()).toHaveLength(0);
      expect(store.getSyncCursor()).toBe(0);
      expect(store.getPendingUploadDocs()).toHaveLength(0);

      // Re-login as User A restores docs and cursor
      store.setAuthSession(makeSession('user-a', 'a@example.com'));
      expect(store.listDocuments()).toHaveLength(3);
      expect(store.getSyncCursor()).toBe(15);

      // Switching serverUrl for the same user isolates cursor and deviceId
      store.setAuthSession(makeSession('user-a', 'a@example.com', 'https://other.clipopo.app/'));
      expect(store.getSyncCursor()).toBe(0);
      store.setSyncCursor(99);
      expect(store.getSyncCursor()).toBe(99);

      store.setAuthSession(makeSession('user-a', 'a@example.com', 'http://127.0.0.1:8787'));
      expect(store.getSyncCursor()).toBe(15);

      store.setDeviceIdForEmail('a@example.com', 'dev-server-1', 'http://127.0.0.1:8787');
      store.setDeviceIdForEmail('a@example.com', 'dev-server-2', 'https://other.clipopo.app');
      expect(store.getDeviceIdForEmail('a@example.com', 'http://127.0.0.1:8787/')).toBe(
        'dev-server-1',
      );
      expect(store.getDeviceIdForEmail('a@example.com', 'https://other.clipopo.app')).toBe(
        'dev-server-2',
      );
    } finally {
      store.close();
    }
  });

  it('recomputes assetHashes automatically when contentMd is updated', () => {
    const store = createTestStore();
    try {
      const h1 = 'a'.repeat(64);
      const h2 = 'b'.repeat(64);
      const doc = store.createDocument({
        id: 'doc-assets',
        kind: 'note',
        title: 'Assets',
        contentMd: `![one](blob://${h1})`,
      });
      expect(doc.assetHashes).toEqual([h1]);
      expect(doc.localRev).toBe(1);

      const updated = store.updateDocument('doc-assets', {
        contentMd: `![two](blob://${h2})`,
      });
      expect(updated?.assetHashes).toEqual([h2]);
      expect(updated?.localRev).toBe(2);
    } finally {
      store.close();
    }
  });

  it('searches lightweight summaries via FTS5 trigram and LIKE fallback without loading contentMd', () => {
    const store = createTestStore();
    try {
      store.createDocument({
        id: 'doc-fts-1',
        kind: 'video_note',
        title: '分布式系统讲座',
        contentMd: '第 12 分钟讲到了 Raft 共识算法以及视频字幕索引设计。',
        tags: ['架构', '视频笔记'],
        sourceUrl: 'https://video.example.com/raft',
      });
      store.createDocument({
        id: 'doc-fts-2',
        kind: 'note',
        title: '短笔记',
        contentMd: '今天买了一杯咖啡',
        tags: ['生活'],
      });
      store.createDocument({
        id: 'doc-deleted',
        kind: 'note',
        title: '已删除视频笔记',
        contentMd: '包含 Raft 但已被删除',
      });
      store.softDeleteDocument('doc-deleted');

      const allSummaries = store.listDocumentSummaries();
      expect(allSummaries).toHaveLength(2);
      expect('contentMd' in (allSummaries[0] as Record<string, unknown>)).toBe(false);

      // 3+ char CJK & English terms use FTS5 trigram and match body text
      const ftsCjk = store.listDocumentSummaries({ query: '字幕索引' });
      expect(ftsCjk.map((d) => d.id)).toEqual(['doc-fts-1']);

      const ftsEn = store.listDocumentSummaries({ query: 'Raft' });
      expect(ftsEn.map((d) => d.id)).toEqual(['doc-fts-1']);

      // 1-2 char CJK falls back cleanly to SQL LIKE
      const shortCjk = store.listDocumentSummaries({ query: '咖啡' });
      expect(shortCjk.map((d) => d.id)).toEqual(['doc-fts-2']);

      // FTS5 update trigger reflects edits
      store.updateDocument('doc-fts-2', { contentMd: '今天学习了 TypeScript 编译器原理' });
      expect(store.listDocumentSummaries({ query: '咖啡' })).toHaveLength(0);
      expect(store.listDocumentSummaries({ query: 'TypeScript' }).map((d) => d.id)).toEqual([
        'doc-fts-2',
      ]);
    } finally {
      store.close();
    }
  });
});
