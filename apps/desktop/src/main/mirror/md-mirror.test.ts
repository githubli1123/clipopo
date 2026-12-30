import { mkdirSync, writeFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, describe, expect, it } from 'vitest';
import { TestLocalStore } from '../db/test-local-store.js';
import { CasBlobStore, toByteStream } from '../storage/cas-blob-store.js';
import { MdMirrorService } from './md-mirror.js';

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

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('MdMirrorService (Scheme A+)', () => {
  it('leaves suffix collisions, unowned folders, edited files and extra user files alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-vault-'));
    tempDirs.push(dir);
    const store = new TestLocalStore(':memory:');
    const mirror = new MdMirrorService(
      store,
      new CasBlobStore(join(dir, 'blobs'), store),
      createNoopLogger(),
    );
    try {
      store.setMirrorConfig({ enabled: true, targetDir: dir });
      const userDir = join(dir, 'Private-12345678');
      mkdirSync(userDir);
      writeFileSync(join(userDir, 'index.md'), 'private');
      const doc = store.createDocument({
        id: '12345678-a',
        title: 'First',
        kind: 'note',
        contentMd: 'test',
      });
      await mirror.syncDocument(doc);
      const other = store.createDocument({
        id: '12345678-b',
        title: 'Second',
        kind: 'note',
        contentMd: 'other',
      });
      await mirror.syncDocument(other);
      const custom = join(dir, 'First-12345678', 'mine.txt');
      writeFileSync(custom, 'handmade');
      const edited = join(dir, 'Second-12345678', 'index.md');
      writeFileSync(edited, 'edited');
      await mirror.syncDocument({ ...doc, title: 'Private' });
      await mirror.syncDocument({ ...other, deletedAt: 'today' });
      await mirror.syncDocument({ ...doc, title: 'Private', deletedAt: 'today' });
      expect(readFileSync(join(userDir, 'index.md'), 'utf8')).toBe('private');
      expect(readFileSync(custom, 'utf8')).toBe('handmade');
      expect(readFileSync(edited, 'utf8')).toBe('edited');
    } finally {
      store.close();
    }
  });

  it('exports readable markdown with relative assets, handles rename, and cleans up deletions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-mirror-'));
    tempDirs.push(dir);
    const mirrorDir = join(dir, 'obsidian-vault');

    const store = new TestLocalStore(join(dir, 'clipopo.db'));
    const cas = new CasBlobStore(join(dir, 'blobs'), store);
    const mirror = new MdMirrorService(store, cas, createNoopLogger());

    try {
      store.setMirrorConfig({ enabled: true, targetDir: mirrorDir });
      const ingested = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: toByteStream(new Uint8Array([137, 80, 78, 71])),
      });
      if (!ingested.ok) {
        throw new Error('ingest failed');
      }

      const hash = ingested.value.hash;
      const doc = store.createDocument({
        id: '12345678-aaaa-bbbb-cccc-111122223333',
        kind: 'article_clip',
        title: 'First Title',
        contentMd: `Paragraph ![diagram](blob://${hash})`,
        tags: ['local-first'],
        sourceUrl: 'https://example.com/post',
        assetHashes: [hash],
      });

      await mirror.syncDocument(doc);
      const firstFolder = join(mirrorDir, 'First-Title-12345678');
      const mdContent = readFileSync(join(firstFolder, 'index.md'), 'utf8');
      expect(mdContent).toContain('title: "First Title"');
      expect(mdContent).toContain(`![diagram](assets/${hash.slice(0, 12)}.png)`);
      expect(existsSync(join(firstFolder, 'assets', `${hash.slice(0, 12)}.png`))).toBe(true);

      const renamed = store.updateDocument(doc.id, { title: 'Renamed Title' });
      if (!renamed) {
        throw new Error('rename failed');
      }
      await mirror.syncDocument(renamed);
      expect(existsSync(firstFolder)).toBe(false);
      expect(existsSync(join(mirrorDir, 'Renamed-Title-12345678', 'index.md'))).toBe(true);

      const deleted = store.softDeleteDocument(doc.id);
      if (!deleted) {
        throw new Error('delete failed');
      }
      await mirror.syncDocument(deleted);
      expect(existsSync(join(mirrorDir, 'Renamed-Title-12345678'))).toBe(false);

      const videoIngest = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'video/mp4',
        stream: toByteStream(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])),
      });
      if (!videoIngest.ok) {
        throw new Error('video ingest failed');
      }
      const vHash = videoIngest.value.hash;
      const vDoc = store.createDocument({
        id: 'abcdef12-0000-0000-0000-000000000000',
        kind: 'video_note',
        title: 'Quote "Video" \\ Note',
        contentMd: `[video](blob://${vHash})`,
        assetHashes: [vHash],
      });
      await mirror.syncDocument(vDoc);
      const videoFolder = join(mirrorDir, 'Quote-Video-Note-abcdef12');
      const videoMd = readFileSync(join(videoFolder, 'index.md'), 'utf8');
      expect(videoMd).toContain('title: "Quote \\"Video\\" \\\\ Note"');
      expect(existsSync(join(videoFolder, 'assets', `${vHash.slice(0, 12)}.mp4`))).toBe(true);

      // Concurrent syncDocument calls for the same document serialize cleanly
      const rev1 = store.updateDocument(vDoc.id, {
        title: 'Concurrent One',
      });
      const rev2 = store.updateDocument(vDoc.id, { title: 'Concurrent Final' });
      if (!rev1 || !rev2) {
        throw new Error('concurrent update failed');
      }
      await Promise.all([mirror.syncDocument(rev1), mirror.syncDocument(rev2)]);
      expect(existsSync(join(mirrorDir, 'Concurrent-Final-abcdef12', 'index.md'))).toBe(true);
      expect(existsSync(join(mirrorDir, 'Concurrent-One-abcdef12'))).toBe(false);

      // Exports media:// refs with Obsidian-friendly degradation (local video, poster fallback, embed link)
      const posterIngest = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/jpeg',
        stream: toByteStream(new Uint8Array([255, 216, 255])),
      });
      if (!posterIngest.ok) {
        throw new Error('poster ingest failed');
      }
      const pHash = posterIngest.value.hash;
      const richDoc = store.createDocument({
        id: '99887766-0000-0000-0000-000000000000',
        kind: 'article_clip',
        title: 'Rich Mirror Doc',
        contentMd: [
          '![Local](media://m1)',
          '',
          '![Remote](media://m2)',
          '',
          '![Bili](media://m3)',
        ].join('\n'),
        mediaManifest: [
          {
            id: 'm1',
            kind: 'video',
            sourceUrl: 'https://cdn.example.com/local.mp4',
            blobHash: vHash,
            status: 'local',
          },
          {
            id: 'm2',
            kind: 'video',
            sourceUrl: 'https://cdn.example.com/remote.mp4',
            posterUrl: 'https://cdn.example.com/poster.jpg',
            posterBlobHash: pHash,
            blobHash: null,
            status: 'remote_only',
          },
          {
            id: 'm3',
            kind: 'embed',
            provider: 'bilibili',
            sourceUrl: 'https://player.bilibili.com/player.html?bvid=BV1xx',
            title: 'B站演示',
            status: 'remote_only',
          },
        ],
      });
      await mirror.syncDocument(richDoc);
      const richFolder = join(mirrorDir, 'Rich-Mirror-Doc-99887766');
      const richMd = readFileSync(join(richFolder, 'index.md'), 'utf8');
      expect(richMd).toContain(`![[assets/${vHash.slice(0, 12)}.mp4]]`);
      expect(richMd).toContain(
        `[![Remote](assets/${pHash.slice(0, 12)}.jpg)](https://cdn.example.com/remote.mp4)`,
      );
      expect(richMd).toContain('[▶ Bili](https://player.bilibili.com/player.html?bvid=BV1xx)');
    } finally {
      store.close();
    }
  });

  it('places mirrored documents in up to 3-level folderPath subdirectories and preserves relative assets across moves', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-mirror-folders-'));
    tempDirs.push(dir);
    const mirrorDir = join(dir, 'vault');
    const store = new TestLocalStore(join(dir, 'clipopo.db'));
    const cas = new CasBlobStore(join(dir, 'blobs'), store);
    const mirror = new MdMirrorService(store, cas, createNoopLogger());

    try {
      store.setMirrorConfig({ enabled: true, targetDir: mirrorDir });
      const ingested = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: toByteStream(new Uint8Array([137, 80, 78, 71, 13, 10])),
      });
      if (!ingested.ok) throw new Error('ingest failed');
      const hash = ingested.value.hash;

      const doc = store.createDocument({
        id: '11223344-aaaa-bbbb-cccc-111122223333',
        kind: 'note',
        title: 'Deep Paper',
        folderPath: '研究/AI/论文',
        contentMd: `See ![fig](blob://${hash})`,
        assetHashes: [hash],
      });
      await mirror.syncDocument(doc);

      const nestedDir = join(mirrorDir, '研究', 'AI', '论文', 'Deep-Paper-11223344');
      expect(existsSync(join(nestedDir, 'index.md'))).toBe(true);
      expect(readFileSync(join(nestedDir, 'index.md'), 'utf8')).toContain('folder: "研究/AI/论文"');
      expect(readFileSync(join(nestedDir, 'index.md'), 'utf8')).toContain(
        `![fig](assets/${hash.slice(0, 12)}.png)`,
      );
      expect(existsSync(join(nestedDir, 'assets', `${hash.slice(0, 12)}.png`))).toBe(true);

      // Move to 1-level folder -> old 3-level empty folders pruned, relative assets still intact
      const moved = store.updateDocument(doc.id, { folderPath: '归档' });
      if (!moved) throw new Error('move failed');
      await mirror.syncDocument(moved);
      const archiveDir = join(mirrorDir, '归档', 'Deep-Paper-11223344');
      expect(existsSync(join(archiveDir, 'index.md'))).toBe(true);
      expect(existsSync(join(archiveDir, 'assets', `${hash.slice(0, 12)}.png`))).toBe(true);
      expect(existsSync(join(mirrorDir, '研究'))).toBe(false);

      // Move to root (null) -> empty 归档 folder pruned
      const rooted = store.updateDocument(doc.id, { folderPath: null });
      if (!rooted) throw new Error('root move failed');
      await mirror.syncDocument(rooted);
      expect(existsSync(join(mirrorDir, 'Deep-Paper-11223344', 'index.md'))).toBe(true);
      expect(existsSync(join(mirrorDir, '归档'))).toBe(false);
    } finally {
      store.close();
    }
  });
});
