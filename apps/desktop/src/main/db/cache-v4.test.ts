import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MAX_CLOUD_BLOB_BYTES } from '@clipopo/shared';
import { expect, it } from 'vitest';
import { LocalStore } from './local-store.js';
import { getLegacyLocalDataSummary, listLegacyLocalDocuments } from './local-store-legacy.js';

const largeHash = 'c'.repeat(64);
const sourceUrl = 'https://example.org/video.mp4';
const now = '2026-12-01T00:00:00.000Z';
const user = { id: 'u1', email: 'alice@example.org', createdAt: now };
const active = {
  user,
  device: {
    id: 'd1',
    userId: user.id,
    name: 'Desktop',
    platform: 'desktop_mac' as const,
    createdAt: now,
    lastSeenAt: now,
  },
  accessToken: 'test',
  serverUrl: 'https://clip.example/',
};

function seedV4(path: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE documents (
        id TEXT PRIMARY KEY, owner_user_id TEXT, kind TEXT NOT NULL,
        title TEXT NOT NULL, content_md TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]',
        source_url TEXT, author TEXT, published_at TEXT, clip_rule TEXT,
        word_count INTEGER NOT NULL DEFAULT 0, asset_hashes_json TEXT NOT NULL DEFAULT '[]',
        sync_policy TEXT NOT NULL DEFAULT 'inherit', sync_status TEXT NOT NULL DEFAULT 'local',
        base_version INTEGER NOT NULL DEFAULT 0, local_rev INTEGER NOT NULL DEFAULT 1,
        conflict_of TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
        media_manifest_json TEXT NOT NULL DEFAULT '[]', folder_path TEXT
      );
      CREATE TABLE blobs (hash TEXT PRIMARY KEY, byte_size INTEGER NOT NULL, mime_type TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE kv_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO kv_state VALUES ('sync_cursor:https://clip.example:u1', '288', '2026-12-14');
      PRAGMA user_version=4;
    `);
    db.prepare('INSERT INTO kv_state VALUES (?,?,?)').run(
      'auth_session',
      JSON.stringify(active),
      now,
    );
    db.prepare('INSERT INTO blobs VALUES (?,?,?,?)').run(
      largeHash,
      MAX_CLOUD_BLOB_BYTES + 1,
      'video/mp4',
      now,
    );
    const insert = db.prepare(`INSERT INTO documents (
      id,owner_user_id,kind,title,content_md,created_at,updated_at,
      sync_status,sync_policy,base_version,media_manifest_json,asset_hashes_json
    ) VALUES (?,?, 'article_clip', 'Saved Article', '![Video](media://m1)', ?, ?, ?, ?, 1, ?, ?)`);
    const media = [{ id: 'm1', kind: 'video', status: 'local', blobHash: largeHash, sourceUrl }];
    insert.run(
      'cached',
      user.id,
      now,
      now,
      'synced',
      'inherit',
      JSON.stringify(media),
      JSON.stringify([largeHash]),
    );
    insert.run('private', user.id, now, now, 'local', 'local_only', '[]', '[]');
    insert.run('unsent', user.id, now, now, 'pending_upload', 'inherit', '[]', '[]');
    insert.run('conflict', user.id, now, now, 'conflict', 'local_only', '[]', '[]');
    insert.run('revoking', user.id, now, now, 'pending_cloud_revoke', 'local_only', '[]', '[]');
    insert.run('other', 'other-user', now, now, 'local', 'local_only', '[]', '[]');
    insert.run('guest', null, now, now, 'local', 'local_only', '[]', '[]');
  } finally {
    db.close();
  }
}

it('upgrades V4 offline, refreshes the cursor once and keeps unsent drafts and local large media through the first pull', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-v4-'));
  const path = join(dir, 'desktop.sqlite');
  seedV4(path);
  let store = new LocalStore(path);
  try {
    expect(store.getSyncCursor()).toBe(0);
    expect(store.getDocument('cached')?.mediaManifest[0]?.blobHash).toBe(largeHash);
    expect(store.getCloudDocument('cached')?.mediaManifest[0]?.blobHash).toBeNull();
    expect(store.isBlobReferencedByCloudSyncDoc(largeHash)).toBe(false);
    expect(store.getCloudDocument('unsent')).toBeNull();
    expect(getLegacyLocalDataSummary(store)).toEqual({
      unownedCount: 1,
      localOnlyCount: 2,
      pendingRevokeCount: 1,
      conflictCount: 1,
      totalCount: 5,
    });
    const server = {
      id: 'cached',
      userId: user.id,
      kind: 'article_clip' as const,
      title: 'Server',
      contentMd: '![Video](media://m1)',
      tags: [],
      sourceUrl: null,
      author: null,
      publishedAt: null,
      clipRule: null,
      wordCount: 0,
      assetHashes: [],
      mediaManifest: [
        {
          id: 'm1',
          kind: 'video' as const,
          status: 'remote_only' as const,
          sourceUrl,
          blobHash: null,
        },
      ],
      version: 1,
      syncSeq: 16,
      hasPreviousSnapshot: true,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    store.applyRemoteDocument(server);
    store.applyRemoteDocument({ ...server, id: 'unsent', syncSeq: 17 });
    expect(store.getDocument('cached')).toMatchObject({
      syncSeq: 16,
      hasPreviousSnapshot: true,
      mediaManifest: [{ blobHash: largeHash }],
    });
    expect(store.getDocument('unsent')!.title).toBe('Server');
    expect(listLegacyLocalDocuments(store).find((doc) => doc.id === 'unsent')?.title).toBe(
      'Saved Article',
    );
    store.setSyncCursor(288);
    store.close();
    store = new LocalStore(path);
    expect(store.getSyncCursor()).toBe(288);
    expect(store.getDocument('cached')?.mediaManifest[0]?.blobHash).toBe(largeHash);
    store.setAuthSession(null);
    expect(listLegacyLocalDocuments(store).map((doc) => doc.id)).toEqual(['guest']);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('classifies inherited private rows before deleting old defaults and provider secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-private-'));
  const path = join(dir, 'desktop.sqlite');
  seedV4(path);
  const old = new DatabaseSync(path);
  old.exec(`
    INSERT INTO kv_state VALUES ('default_sync_policy', 'local_only', '2026-12-14');
    INSERT INTO kv_state VALUES ('video_ai_providers', 'old encrypted config', '2026-12-14');
    INSERT INTO kv_state VALUES ('video_proxy_url', 'http://localhost:1234', '2026-12-14');
  `);
  old.close();
  const store = new LocalStore(path);
  try {
    expect(store.getCloudDocument('cached')).toBeNull();
    expect(store.getDocument('cached')?.syncStatus).toBe('local');
    expect(listLegacyLocalDocuments(store).some((doc) => doc.id === 'cached')).toBe(true);
    expect(store.getKv('default_sync_policy')).toBeNull();
    expect(store.getKv('video_ai_providers')).toBeNull();
    expect(store.getKv('video_proxy_url')).toBe('http://localhost:1234');
    expect(store.getAuthSession()?.user.id).toBe(user.id);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
