import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalStore } from '../db/local-store.js';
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
  it('exports readable markdown with relative assets, handles rename, and cleans up deletions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-mirror-'));
    tempDirs.push(dir);
    const mirrorDir = join(dir, 'obsidian-vault');

    const store = new LocalStore(join(dir, 'clipopo.db'));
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
    } finally {
      store.close();
    }
  });
});
