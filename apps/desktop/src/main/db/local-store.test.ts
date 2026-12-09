import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CloudDocument } from '@clipopo/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalStore } from './local-store.js';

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
      expect(applied.conflictDoc?.title).toBe('[冲突副本] My Note');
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
});
