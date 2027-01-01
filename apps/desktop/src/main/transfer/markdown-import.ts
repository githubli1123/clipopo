import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { extractBlobHashesFromMarkdown, type DocumentKind } from '@clipopo/shared';
import type { DocumentWriter } from '../document-mutations.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import {
  deriveFallbackTitle,
  normalizeImportedFolderSegments,
  parseMarkdownFrontmatter,
} from './markdown-frontmatter.js';
import {
  rewriteAndIngestMarkdownImages,
  type ImportAssetContext,
} from './markdown-import-assets.js';

const SKIP_DIRS = new Set(['.git', '.obsidian', '.trash', 'node_modules', '__MACOSX']);
const MARKDOWN_EXTS = new Set(['.md', '.markdown']);
const MAX_MARKDOWN_FILE_BYTES = 5 * 1024 * 1024;

export interface MarkdownImportErrorItem {
  readonly path: string;
  readonly message: string;
}

export interface MarkdownImportResult {
  readonly importedCount: number;
  readonly flattenedFolderCount: number;
  readonly assetCount: number;
  readonly skippedCount: number;
  readonly attachmentIssues: readonly MarkdownImportErrorItem[];
  readonly errors: readonly MarkdownImportErrorItem[];
}

interface ScannedDirectory {
  readonly realRoot: string;
  readonly mdFiles: readonly string[];
  readonly mdCountByDir: ReadonlyMap<string, number>;
  readonly filenameIndex: ReadonlyMap<string, readonly string[]>;
}

async function scanMarkdownDirectory(
  rootDir: string,
  signal?: AbortSignal,
): Promise<ScannedDirectory> {
  const realRoot = await realpath(rootDir);
  const visitedDirs = new Set<string>([realRoot]);
  const mdFiles: string[] = [];
  const mdCountByDir = new Map<string, number>();
  const filenameIndex = new Map<string, string[]>();

  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      signal?.throwIfAborted();
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = join(dir, entry.name);
      let realEntry: string;
      try {
        realEntry = await realpath(fullPath);
      } catch {
        continue;
      }
      if (realEntry !== realRoot && !realEntry.startsWith(realRoot + sep)) {
        continue;
      }

      if (entry.isDirectory()) {
        if (visitedDirs.has(realEntry)) continue;
        visitedDirs.add(realEntry);
        await walk(realEntry);
        continue;
      }

      if (!entry.isFile()) continue;
      const ext = extname(entry.name).toLowerCase();
      if (MARKDOWN_EXTS.has(ext)) {
        mdFiles.push(realEntry);
        mdCountByDir.set(dir, (mdCountByDir.get(dir) ?? 0) + 1);
      } else {
        const key = entry.name.toLowerCase();
        const existing = filenameIndex.get(key) ?? [];
        existing.push(realEntry);
        filenameIndex.set(key, existing);
      }
    }
  };

  await walk(realRoot);
  return { realRoot, mdFiles, mdCountByDir, filenameIndex };
}

function resolveRawFolderSegments(params: {
  readonly mdFilePath: string;
  readonly realRoot: string;
  readonly mdCountByDir: ReadonlyMap<string, number>;
  readonly frontmatterFolder?: string;
}): readonly string[] {
  const mdDir = dirname(params.mdFilePath);
  const relDir = relative(params.realRoot, mdDir);
  const dirSegments = relDir && relDir !== '.' ? relDir.split(sep).filter(Boolean) : [];

  const isSingleArticleBundle =
    basename(params.mdFilePath).toLowerCase() === 'index.md' &&
    dirSegments.length > 0 &&
    (params.mdCountByDir.get(mdDir) ?? 0) === 1;

  const categorySegments = isSingleArticleBundle ? dirSegments.slice(0, -1) : dirSegments;
  if (categorySegments.length > 0) {
    return categorySegments;
  }
  if (params.frontmatterFolder) {
    return params.frontmatterFolder.split('/').filter(Boolean);
  }
  return [];
}

function deriveFileStem(mdFilePath: string, isBundle: boolean): string {
  if (isBundle) {
    const parentName = basename(dirname(mdFilePath));
    return parentName.replace(/-[a-zA-Z0-9_-]{8}$/, '') || parentName;
  }
  return basename(mdFilePath, extname(mdFilePath));
}

async function importSingleMarkdownFile(params: {
  readonly mdFilePath: string;
  readonly rawCategorySegments: readonly string[];
  readonly isSingleArticleBundle: boolean;
  readonly assetCtx: ImportAssetContext;
  readonly signal?: AbortSignal;
  readonly createDocument: DocumentWriter['create'];
}): Promise<{
  readonly flattened: boolean;
  readonly assetCount: number;
  readonly issues: string[];
  readonly skipped: boolean;
}> {
  const fileStat = await stat(params.mdFilePath);
  if (!fileStat.isFile() || fileStat.size === 0 || fileStat.size > MAX_MARKDOWN_FILE_BYTES) {
    return { flattened: false, assetCount: 0, skipped: true, issues: [] };
  }

  const rawText = await readFile(params.mdFilePath, 'utf8');
  const { fields, bodyMd } = parseMarkdownFrontmatter(rawText);
  if (extractBlobHashesFromMarkdown(bodyMd).length > 0) {
    throw new Error('文件引用了应用内部附件。请先导出为带相对路径的 Markdown，再导入。');
  }
  const stem = deriveFileStem(params.mdFilePath, params.isSingleArticleBundle);
  const title = fields.title ?? deriveFallbackTitle(bodyMd, stem);
  const effectiveSegments =
    params.rawCategorySegments.length > 0
      ? params.rawCategorySegments
      : (fields.folder?.split('/').filter(Boolean) ?? []);
  const { folderPath, flattened } = normalizeImportedFolderSegments(effectiveSegments);

  const rewritten = await rewriteAndIngestMarkdownImages(
    bodyMd,
    params.mdFilePath,
    params.assetCtx,
  );
  const kind: DocumentKind = fields.kind ?? (fields.sourceUrl ? 'article_clip' : 'note');

  params.signal?.throwIfAborted();
  await params.createDocument({
    kind,
    title,
    contentMd: rewritten.contentMd,
    folderPath,
    tags: fields.tags,
    sourceUrl: fields.sourceUrl ?? null,
    author: fields.author ?? null,
    publishedAt: fields.publishedAt ?? null,
    assetHashes: rewritten.assetHashes,
  });

  return {
    flattened,
    assetCount: rewritten.ingestedCount,
    skipped: false,
    issues: rewritten.issues,
  };
}

export async function importMarkdownDirectory(params: {
  readonly rootDir: string;
  readonly signal?: AbortSignal;
  readonly createDocument: DocumentWriter['create'];
  readonly casStore: CasBlobStore;
}): Promise<MarkdownImportResult> {
  const scanned = await scanMarkdownDirectory(params.rootDir, params.signal);
  const assetCtx: ImportAssetContext = {
    realImportRoot: scanned.realRoot,
    filenameIndex: scanned.filenameIndex,
    casStore: params.casStore,
    ingestedByRealPath: new Map(),
  };

  let importedCount = 0;
  let flattenedFolderCount = 0;
  let assetCount = 0;
  let skippedCount = 0;
  const attachmentIssues: MarkdownImportErrorItem[] = [];
  const errors: MarkdownImportErrorItem[] = [];

  for (const mdFilePath of scanned.mdFiles) {
    params.signal?.throwIfAborted();
    const mdDir = dirname(mdFilePath);
    const isBundle =
      basename(mdFilePath).toLowerCase() === 'index.md' &&
      mdDir !== scanned.realRoot &&
      (scanned.mdCountByDir.get(mdDir) ?? 0) === 1;
    const rawSegments = resolveRawFolderSegments({
      mdFilePath,
      realRoot: scanned.realRoot,
      mdCountByDir: scanned.mdCountByDir,
    });
    try {
      const res = await importSingleMarkdownFile({
        mdFilePath,
        rawCategorySegments: rawSegments,
        isSingleArticleBundle: isBundle,
        assetCtx,
        signal: params.signal,
        createDocument: params.createDocument,
      });
      if (res.skipped) {
        skippedCount += 1;
      } else {
        for (const message of res.issues)
          attachmentIssues.push({ path: relative(scanned.realRoot, mdFilePath), message });
        importedCount++;
        if (res.flattened) flattenedFolderCount += 1;
        assetCount += res.assetCount;
      }
    } catch (error: unknown) {
      params.signal?.throwIfAborted();
      errors.push({
        path: relative(scanned.realRoot, mdFilePath),
        message: error instanceof Error ? error.message : 'Failed to import markdown file',
      });
    }
  }

  params.signal?.throwIfAborted();
  return {
    importedCount,
    flattenedFolderCount,
    assetCount,
    skippedCount,
    attachmentIssues,
    errors,
  };
}

export async function importMarkdownFiles(params: {
  readonly filePaths: readonly string[];
  readonly signal?: AbortSignal;
  readonly createDocument: DocumentWriter['create'];
  readonly casStore: CasBlobStore;
}): Promise<MarkdownImportResult> {
  const ingestedByRealPath = new Map<string, string>();
  let importedCount = 0;
  let flattenedFolderCount = 0;
  let assetCount = 0;
  let skippedCount = 0;
  const attachmentIssues: MarkdownImportErrorItem[] = [];
  const errors: MarkdownImportErrorItem[] = [];

  for (const rawPath of params.filePaths) {
    params.signal?.throwIfAborted();
    try {
      const realFile = await realpath(rawPath);
      if (!MARKDOWN_EXTS.has(extname(realFile).toLowerCase())) {
        skippedCount += 1;
        continue;
      }
      const assetCtx: ImportAssetContext = {
        realImportRoot: dirname(realFile),
        filenameIndex: new Map(),
        casStore: params.casStore,
        ingestedByRealPath,
      };
      const res = await importSingleMarkdownFile({
        mdFilePath: realFile,
        rawCategorySegments: [],
        isSingleArticleBundle: basename(realFile).toLowerCase() === 'index.md',
        assetCtx,
        signal: params.signal,
        createDocument: params.createDocument,
      });
      if (res.skipped) {
        skippedCount += 1;
      } else {
        for (const message of res.issues)
          attachmentIssues.push({ path: basename(rawPath), message });
        importedCount++;
        if (res.flattened) flattenedFolderCount += 1;
        assetCount += res.assetCount;
      }
    } catch (error: unknown) {
      params.signal?.throwIfAborted();
      errors.push({
        path: basename(rawPath),
        message: error instanceof Error ? error.message : 'Failed to import markdown file',
      });
    }
  }

  params.signal?.throwIfAborted();
  return {
    importedCount,
    flattenedFolderCount,
    assetCount,
    skippedCount,
    attachmentIssues,
    errors,
  };
}
