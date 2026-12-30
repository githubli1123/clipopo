import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import {
  deleteLegacyLocalDocumentsByIds,
  getLegacyLocalDataSummary,
  listLegacyLocalDocuments,
} from '../db/local-store-legacy.js';
import { MdMirrorService } from '../mirror/md-mirror.js';
import { CasBlobStore, toByteStream } from '../storage/cas-blob-store.js';
import { exportDocumentsToMarkdownDir } from './markdown-export.js';
import { normalizeImportedFolderSegments } from './markdown-frontmatter.js';
import { importMarkdownDirectory, importMarkdownFiles } from './markdown-import.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK4cAAAAASUVORK5CYII=',
  'base64',
);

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
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Markdown portable export, >3-level folder flattening import, and legacy clear', () => {
  it('exports legacy local docs to standard Markdown, clears only legacy rows safely, and round-trip re-imports with assets', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'clipopo-transfer-rt-'));
    tempDirs.push(workDir);
    const store = new LocalStore(join(workDir, 'clipopo.db'));
    const cas = new CasBlobStore(join(workDir, 'blobs'), store);
    const mirror = new MdMirrorService(store, cas, createNoopLogger());

    try {
      const imgIngest = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: toByteStream(new Uint8Array(TINY_PNG)),
      });
      if (!imgIngest.ok) throw new Error('ingest failed');
      const imgHash = imgIngest.value.hash;

      // 1. Unowned offline doc (legacy)
      const unowned = store.createDocument({
        id: '11111111-0000-0000-0000-000000000001',
        kind: 'article_clip',
        title: 'Offline Clipped Article',
        folderPath: '研究/AI/论文',
        contentMd: `Intro paragraph.\n\n![chart](blob://${imgHash})`,
        tags: ['ai', 'papers'],
        sourceUrl: 'https://example.com/ai-paper',
        author: 'Alice',
        publishedAt: '2026-12-01',
        assetHashes: [imgHash],
      });

      // Sign in as user-1 -> create 1 local_only doc and 1 synced cloud doc
      store.setAuthSession({
        serverUrl: 'https://api.example.com',
        accessToken: 'tok-1',
        user: { id: 'user-1', email: 'u1@example.com', createdAt: '2026-12-01T00:00:00.000Z' },
        device: {
          id: 'dev-1',
          userId: 'user-1',
          name: 'Mac',
          platform: 'desktop_mac',
          lastSeenAt: '2026-12-01T00:00:00.000Z',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      });
      const localOnly = store.createDocument({
        id: '22222222-0000-0000-0000-000000000002',
        kind: 'note',
        title: 'Private Scratchpad',
        folderPath: '随笔',
        contentMd: 'Local only private thoughts.',
        tags: ['private'],
        syncPolicy: 'local_only',
      });
      const cloudSynced = store.createDocument({
        id: '33333333-0000-0000-0000-000000000003',
        kind: 'note',
        title: 'Synced Cloud Note',
        folderPath: '工作',
        contentMd: 'Already safely on server.',
        syncPolicy: 'cloud_sync',
      });
      store.markDocSynced(cloudSynced.id, 1, '2026-12-02T00:00:00.000Z');

      const summaryBefore = getLegacyLocalDataSummary(store);
      expect(summaryBefore).toEqual({
        unownedCount: 1,
        localOnlyCount: 1,
        conflictCount: 0,
        pendingRevokeCount: 0,
        totalCount: 2,
      });

      const exportDir = join(workDir, 'legacy-export');
      const exported = await exportDocumentsToMarkdownDir({
        docs: listLegacyLocalDocuments(store),
        targetDir: exportDir,
        casStore: cas,
      });
      expect(exported.exportedCount).toBe(2);
      expect(exported.assetCount).toBe(1);
      expect(exported.exportedDocIds).toEqual(expect.arrayContaining([unowned.id, localOnly.id]));

      const exportedArticleMd = join(
        exportDir,
        '研究',
        'AI',
        '论文',
        'Offline-Clipped-Article-11111111',
        'index.md',
      );
      expect(existsSync(exportedArticleMd)).toBe(true);
      const rawMd = readFileSync(exportedArticleMd, 'utf8');
      expect(rawMd).toContain('folder: "研究/AI/论文"');
      expect(rawMd).toContain('source: "https://example.com/ai-paper"');
      expect(rawMd).toContain(`![chart](assets/${imgHash.slice(0, 12)}.png)`);

      // Attempting to clear including cloudSynced.id must ONLY delete legacy rows, never cloudSynced!
      const deletedCount = deleteLegacyLocalDocumentsByIds(store, [
        ...exported.exportedDocIds,
        cloudSynced.id,
      ]);
      expect(deletedCount).toBe(2);
      expect(getLegacyLocalDataSummary(store).totalCount).toBe(0);
      expect(store.getDocument(cloudSynced.id)).not.toBeNull();
      expect(store.getDocument(localOnly.id)).toBeNull();

      // Re-import the exported Markdown folder into the logged-in user's workspace
      const reimported = await importMarkdownDirectory({
        rootDir: exportDir,
        localStore: store,
        casStore: cas,
        mdMirror: mirror,
        logger: createNoopLogger(),
      });
      expect(reimported.importedCount).toBe(2);
      expect(reimported.flattenedFolderCount).toBe(0);
      expect(reimported.errors).toEqual([]);

      const docs = store.listDocuments({ includeDeleted: false });
      const importedArticle = docs.find((d) => d.title === 'Offline Clipped Article');
      const importedPrivate = docs.find((d) => d.title === 'Private Scratchpad');
      expect(importedArticle?.folderPath).toBe('研究/AI/论文');
      expect(importedArticle?.kind).toBe('article_clip');
      expect(importedArticle?.sourceUrl).toBe('https://example.com/ai-paper');
      expect(importedArticle?.author).toBe('Alice');
      expect(importedArticle?.tags).toEqual(['ai', 'papers']);
      expect(importedArticle?.contentMd).toContain(`![chart](blob://${imgHash})`);
      expect(importedPrivate?.folderPath).toBe('随笔');
      expect(importedPrivate?.tags).toEqual(['private']);
    } finally {
      store.close();
    }
  });

  it('migrates all 4th+ level folders into the 3rd level, handles Obsidian/Notion assets, and blocks path traversal', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'clipopo-import-flatten-'));
    tempDirs.push(workDir);
    const externalVault = join(workDir, 'external-vault');
    const outsideSecret = join(workDir, 'secret.png');
    writeFileSync(outsideSecret, TINY_PNG);

    // 1..5 level external vault structure (Obsidian + Notion + Clipopo bundle)
    mkdirSync(join(externalVault, '技术', '前端', 'React', 'Hooks', '状态管理', 'my assets'), {
      recursive: true,
    });
    mkdirSync(join(externalVault, '技术', '前端', 'React', 'Context'), { recursive: true });
    mkdirSync(
      join(externalVault, '技术', '前端', 'React', 'Hooks', 'Old-Bundle-a1b2c3d4', 'assets'),
      { recursive: true },
    );
    mkdirSync(join(externalVault, 'attachments'), { recursive: true });
    mkdirSync(join(externalVault, '.obsidian'), { recursive: true });

    // Hidden config file must be skipped
    writeFileSync(join(externalVault, '.obsidian', 'ignored.md'), '# Ignored');
    // Attachments
    writeFileSync(
      join(externalVault, '技术', '前端', 'React', 'Hooks', '状态管理', 'my assets', 'shot 1.png'),
      TINY_PNG,
    );
    writeFileSync(join(externalVault, 'attachments', 'diagram.png'), TINY_PNG);
    writeFileSync(
      join(
        externalVault,
        '技术',
        '前端',
        'React',
        'Hooks',
        'Old-Bundle-a1b2c3d4',
        'assets',
        'b.png',
      ),
      TINY_PNG,
    );

    // 5-level deep note with Notion URL-encoded image, Obsidian wikilink image, and path traversal
    writeFileSync(
      join(
        externalVault,
        '技术',
        '前端',
        'React',
        'Hooks',
        '状态管理',
        'useMemo Guide 0123456789abcdef0123456789abcdef.md',
      ),
      [
        '---',
        'tags:',
        '  - react',
        '  - "#hooks"',
        '---',
        '',
        '# useMemo 深度指南',
        '',
        '![Notion Img](my%20assets/shot%201.png)',
        '![[diagram.png|600]]',
        '![Escape](../../../../../../secret.png)',
      ].join('\n'),
    );

    // 4-level deep note
    writeFileSync(
      join(externalVault, '技术', '前端', 'React', 'Context', 'provider.md'),
      'Context provider notes without frontmatter.',
    );

    // 4-level deep Clipopo page bundle (category depth = 4 -> flattened to 3)
    writeFileSync(
      join(externalVault, '技术', '前端', 'React', 'Hooks', 'Old-Bundle-a1b2c3d4', 'index.md'),
      ['---', 'title: "Nested Bundle Doc"', '---', '', '![pic](assets/b.png)'].join('\n'),
    );

    // 2-level note (not flattened)
    writeFileSync(join(externalVault, '技术', '前端', 'css.md'), '# CSS Tips\n\nGrid and Flexbox.');

    const store = new LocalStore(join(workDir, 'clipopo.db'));
    const cas = new CasBlobStore(join(workDir, 'blobs'), store);
    const mirror = new MdMirrorService(store, cas, createNoopLogger());

    try {
      const res = await importMarkdownDirectory({
        rootDir: externalVault,
        localStore: store,
        casStore: cas,
        mdMirror: mirror,
        logger: createNoopLogger(),
      });

      expect(res.importedCount).toBe(4);
      expect(res.flattenedFolderCount).toBe(3);
      expect(res.errors).toEqual([]);

      const docs = store.listDocuments({ includeDeleted: false });
      const deepDoc = docs.find((d) => d.title === 'useMemo 深度指南');
      const contextDoc = docs.find((d) => d.title === 'provider');
      const bundleDoc = docs.find((d) => d.title === 'Nested Bundle Doc');
      const cssDoc = docs.find((d) => d.title === 'CSS Tips');

      expect(deepDoc?.folderPath).toBe('技术/前端/React');
      expect(deepDoc?.tags).toEqual(['react', 'hooks']);
      expect(deepDoc?.contentMd).toMatch(/!\[Notion Img\]\(blob:\/\/[a-f0-9]{64}\)/);
      expect(deepDoc?.contentMd).toMatch(/!\[diagram\.png\]\(blob:\/\/[a-f0-9]{64}\)/);
      // Path traversal outside import root must NOT be ingested
      expect(deepDoc?.contentMd).toContain('![Escape](../../../../../../secret.png)');

      expect(contextDoc?.folderPath).toBe('技术/前端/React');
      expect(bundleDoc?.folderPath).toBe('技术/前端/React');
      expect(bundleDoc?.contentMd).toMatch(/!\[pic\]\(blob:\/\/[a-f0-9]{64}\)/);
      expect(cssDoc?.folderPath).toBe('技术/前端');
    } finally {
      store.close();
    }
  });

  it('sanitizes reserved/illegal folder segments and clamps frontmatter folder on single file import', async () => {
    const normalized = normalizeImportedFolderSegments(['CON', 'AI: Research?', 'L3.', 'L4', 'L5']);
    expect(normalized).toEqual({
      folderPath: '_CON/AI Research/L3',
      flattened: true,
    });

    const workDir = mkdtempSync(join(tmpdir(), 'clipopo-import-files-'));
    tempDirs.push(workDir);
    const singleFile = join(workDir, 'single.md');
    writeFileSync(
      singleFile,
      [
        '---',
        'title: "Standalone Imported Note"',
        'folder: "A/B/C/D/E"',
        'tags: ["one", "two"]',
        '---',
        '',
        'Standalone body text.',
      ].join('\n'),
    );

    const store = new LocalStore(join(workDir, 'clipopo.db'));
    const cas = new CasBlobStore(join(workDir, 'blobs'), store);
    const mirror = new MdMirrorService(store, cas, createNoopLogger());
    try {
      const res = await importMarkdownFiles({
        filePaths: [singleFile],
        localStore: store,
        casStore: cas,
        mdMirror: mirror,
        logger: createNoopLogger(),
      });
      expect(res.importedCount).toBe(1);
      expect(res.flattenedFolderCount).toBe(1);
      const doc = store.listDocuments({ includeDeleted: false })[0];
      expect(doc?.title).toBe('Standalone Imported Note');
      expect(doc?.folderPath).toBe('A/B/C');
      expect(doc?.tags).toEqual(['one', 'two']);
    } finally {
      store.close();
    }
  });
});
