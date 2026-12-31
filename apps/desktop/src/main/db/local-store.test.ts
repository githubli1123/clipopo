import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalStore } from './local-store.js';
import { TestLocalStore } from './test-local-store.js';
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

function createTestStore(): TestLocalStore {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-localstore-'));
  tempDirs.push(dir);
  return new TestLocalStore(join(dir, 'clipopo.db'));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('TestLocalStore (node:sqlite)', () => {
  it('persists KV settings across re-open', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-kv-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'clipopo.db');

    const store1 = new TestLocalStore(dbPath);
    store1.setSyncCursor(42);
    store1.setMirrorConfig({ enabled: true, targetDir: 'D:\\Obsidian\\Clipopo' });
    store1.close();

    const store2 = new TestLocalStore(dbPath);
    try {
      expect(store2.getSyncCursor()).toBe(42);
      expect(store2.getMirrorConfig()).toEqual({
        enabled: true,
        targetDir: 'D:\\Obsidian\\Clipopo',
      });
    } finally {
      store2.close();
    }
  });

  it.each([0, 1, 4, 6, 99])(
    'refuses an existing database at version %i without modifying it',
    (version) => {
      const dir = mkdtempSync(join(tmpdir(), 'clipopo-original-'));
      tempDirs.push(dir);
      const path = join(dir, 'original.db');
      const original = new DatabaseSync(path);
      original.exec(
        "CREATE TABLE documents(title TEXT); INSERT INTO documents VALUES ('private'); PRAGMA user_version = " +
          String(version),
      );
      original.close();
      expect(() => new LocalStore(path)).toThrow('独立的新目录');
      const check = new DatabaseSync(path, { readOnly: true });
      try {
        expect(check.prepare('PRAGMA user_version').get()?.['user_version']).toBe(version);
        expect(check.prepare('SELECT * FROM documents').all()).toEqual([{ title: 'private' }]);
        expect(check.prepare('PRAGMA journal_mode').get()?.['journal_mode']).toBe('delete');
      } finally {
        check.close();
      }
    },
  );

  it('starts empty and ignores settings without a server and account', () => {
    const store = new LocalStore(':memory:');
    try {
      expect(store.getAuthSession()).toBeNull();
      expect(store.listDocuments()).toEqual([]);
      expect(() => store.setSyncCursor(1)).toThrow();
      store.setKv('device_id:a@example.com', 'obsolete');
      store.setKv('sync_cursor:user-a', '42');
      store.setAuthSession(makeSession('user-a', 'a@example.com'));
      expect(store.getDeviceIdForEmail('a@example.com', 'https://new.example')).toBeNull();
      expect(store.getSyncCursor()).toBe(0);
    } finally {
      store.close();
    }
  });

  it('isolates cached records, cursors and device IDs by server and account', () => {
    const store = createTestStore();
    try {
      store.setAuthSession(makeSession('user-a', 'a@example.com'));
      store.setSyncCursor(15);
      store.createDocument({ id: 'a', kind: 'note', title: 'A', contentMd: 'body' });
      expect(store.getDocument('a')?.syncStatus).toBe('synced');
      store.setAuthSession(makeSession('user-b', 'b@example.com'));
      expect(store.listDocuments()).toHaveLength(0);
      expect(store.getSyncCursor()).toBe(0);
      store.setAuthSession(makeSession('user-a', 'a@example.com'));
      expect(store.listDocuments()).toHaveLength(1);
      expect(store.getSyncCursor()).toBe(15);

      // Switching serverUrl for the same user isolates cursor and deviceId
      store.setAuthSession(makeSession('user-a', 'a@example.com', 'https://other.clipopo.app/'));
      expect(store.getSyncCursor()).toBe(0);
      expect(store.listDocuments()).toHaveLength(0);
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

  it('protects media manifest hashes from GC and omits the manifest in summaries', () => {
    const store = createTestStore();
    try {
      const posterHash = 'd'.repeat(64);
      const videoDoc = store.createDocument({
        id: 'rich-1',
        kind: 'article_clip',
        title: 'Rich Video Doc',
        contentMd: '![Video](media://m1)',
        mediaManifest: [
          {
            id: 'm1',
            kind: 'video',
            sourceUrl: 'https://cdn.example.com/v.mp4',
            posterUrl: 'https://cdn.example.com/p.jpg',
            posterBlobHash: posterHash,
            blobHash: null,
            status: 'remote_only',
          },
        ],
      });
      expect(videoDoc.mediaManifest).toHaveLength(1);
      expect(store.getReferencedBlobHashesAllAccounts().has(posterHash)).toBe(true);

      const summary = store.listDocumentSummaries({ query: 'Rich' })[0];
      expect(summary?.id).toBe('rich-1');
      expect('mediaManifest' in (summary as Record<string, unknown>)).toBe(false);
    } finally {
      store.close();
    }
  });

  it('updateDocumentAtomic merges against latest state without losing concurrent edits', () => {
    const store = new TestLocalStore(':memory:');
    try {
      const doc = store.createDocument({
        id: 'atomic-1',
        kind: 'article_clip',
        title: 'Original',
        contentMd: 'Body v1',
        mediaManifest: [
          {
            id: 'm1',
            kind: 'embed',
            sourceUrl: 'https://www.youtube.com/watch?v=1',
            role: 'content',
            archiveState: 'metadata_only',
            blobHash: null,
            status: 'remote_only',
          },
        ],
      });

      // Simulate concurrent edit before atomic update runs
      store.updateDocument(doc.id, { contentMd: 'Body v2 edited by user' });

      const merged = store.updateDocumentAtomic(doc.id, (latest) => ({
        contentMd: `${latest.contentMd}\n\nAppended`,
        mediaManifest: latest.mediaManifest.map((m) =>
          m.id === 'm1' ? { ...m, archiveState: 'archived' as const } : m,
        ),
      }));

      expect(merged?.contentMd).toBe('Body v2 edited by user\n\nAppended');
      expect(merged?.mediaManifest[0]?.archiveState).toBe('archived');
      expect(merged?.localRev).toBe(3);
      expect(store.updateDocumentAtomic('missing', () => ({ title: 'x' }))).toBeNull();
    } finally {
      store.close();
    }
  });

  it('updateDocumentAtomic updates clip metadata in place while preserving id, createdAt, and tags', () => {
    const store = createTestStore();
    try {
      const created = store.createDocument({
        id: 'reparse-meta-1',
        kind: 'article_clip',
        title: 'Old Preview',
        contentMd: 'Short preview',
        tags: ['精选', '稍后读'],
        sourceUrl: 'https://example.com/post?old=1',
        author: null,
        publishedAt: null,
        clipRule: 'generic',
      });

      const updated = store.updateDocumentAtomic(created.id, () => ({
        title: 'Full Article Title',
        contentMd: 'Full article body after login',
        sourceUrl: 'https://example.com/post',
        author: 'Alice',
        publishedAt: '2026-12-20T00:00:00.000Z',
        clipRule: 'zhihu',
      }));

      expect(updated?.id).toBe(created.id);
      expect(updated?.createdAt).toBe(created.createdAt);
      expect(updated?.tags).toEqual(['精选', '稍后读']);
      expect(updated?.title).toBe('Full Article Title');
      expect(updated?.sourceUrl).toBe('https://example.com/post');
      expect(updated?.author).toBe('Alice');
      expect(updated?.publishedAt).toBe('2026-12-20T00:00:00.000Z');
      expect(updated?.clipRule).toBe('zhihu');
      expect(updated?.localRev).toBe(2);
      expect(updated?.syncStatus).toBe('synced');
    } finally {
      store.close();
    }
  });
});
