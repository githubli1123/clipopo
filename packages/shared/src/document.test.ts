import { describe, expect, it } from 'vitest';
import {
  CloudDocumentSchema,
  FolderPathSchema,
  isNewerDocumentWrite,
  recycleBinExpiresAt,
  SyncPushAckSchema,
  SyncPushDocSchema,
} from './index.js';

const document = {
  id: 'doc-1',
  kind: 'article_clip',
  title: '文章',
  contentMd: '正文',
  tags: [],
  wordCount: 2,
  assetHashes: [],
  sourceUrl: null,
  author: null,
  publishedAt: null,
  clipRule: null,
};

const commit = {
  id: document.id,
  version: 2,
  syncSeq: 10,
  updatedAt: '2026-12-29T08:00:00Z',
};

describe('document folders', () => {
  it('normalizes up to three segments identically on push and pull', () => {
    const folderPath = ' 研究 / Cafe\u0301  Notes /案例 ';
    const push = SyncPushDocSchema.parse({ ...document, baseVersion: 1, folderPath });
    const cloud = CloudDocumentSchema.parse({
      ...document,
      ...commit,
      userId: 'user-1',
      folderPath,
      createdAt: commit.updatedAt,
      deletedAt: null,
    });
    expect(push.folderPath).toBe('研究/Café Notes/案例');
    expect(cloud.folderPath).toBe(push.folderPath);
    expect(FolderPathSchema.parse('COM10/Console')).toBe('COM10/Console');
  });

  it('distinguishes leaving the folder alone from explicitly unfiling', () => {
    const push = { ...document, baseVersion: 1 };
    expect(SyncPushDocSchema.parse(push)).not.toHaveProperty('folderPath');
    expect(SyncPushDocSchema.parse({ ...push, folderPath: null }).folderPath).toBeNull();
  });

  it.each([
    '',
    '/root',
    'a/',
    'a//b',
    'a/ /b',
    'a/b/c/d',
    '.',
    'a/../b',
    'a/./b',
    'a\\b',
    'C:/temp',
    'a/\u0000b',
    'a/b\n',
    'a/name.',
    'a/x?y',
    'NUL',
    'a/Con.txt',
    'lpt9.log/b',
    'archive/COM¹',
  ])('rejects unsafe or ambiguous paths (%j)', (path) => {
    expect(FolderPathSchema.safeParse(path).success).toBe(false);
  });
});

describe('server document writes', () => {
  it('orders commits by server sequence, including delayed and duplicate deliveries', () => {
    const current = SyncPushAckSchema.parse(commit);
    const next = { ...current, version: 3, syncSeq: 12, updatedAt: '2026-12-29T07:59:59Z' };
    expect(isNewerDocumentWrite(next, current)).toBe(true);
    expect(isNewerDocumentWrite(current, next)).toBe(false);
    expect(isNewerDocumentWrite(next, next)).toBe(false);
  });

  it('retains deleted documents for exactly 30 days from the server deletion time', () => {
    expect(recycleBinExpiresAt(null)).toBeNull();
    expect(recycleBinExpiresAt('2026-12-29T16:00:00+08:00')).toBe('2027-01-28T08:00:00.000Z');
  });
});
