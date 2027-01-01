import { randomUUID } from 'node:crypto';
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import {
  replaceMarkdownMediaRefs,
  rewriteImageUrls,
  throwAppError,
  type MediaAsset,
} from '@clipopo/shared';
import {
  extractBlobHashesFromMarkdown,
  extractBlobHashesFromMediaManifest,
} from '../db/blob-refs.js';
import type { LocalDocument } from '../db/types.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import { extFromMime } from '../storage/mime.js';
import { buildPortableFrontmatter } from './markdown-frontmatter.js';

export interface MarkdownExportResult {
  readonly targetDir: string;
  readonly exportedCount: number;
  readonly assetCount: number;
}

function safeSlug(raw: string, max = 60): string {
  return (
    (raw || 'untitled')
      .replace(/[\\/:*?"<>|#%&{}$!'@+`=]/g, ' ')
      .replace(/\s+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, max) || 'untitled'
  );
}

function renderPortableMediaLink(
  asset: MediaAsset,
  alt: string,
  blobRelByHash: ReadonlyMap<string, string>,
): string {
  const label = (alt || asset.title || asset.alt || asset.kind).replace(/[\r\n[\]]+/g, ' ').trim();
  const mainRel = asset.blobHash ? blobRelByHash.get(asset.blobHash.toLowerCase()) : undefined;
  const posterRel = asset.posterBlobHash
    ? blobRelByHash.get(asset.posterBlobHash.toLowerCase())
    : undefined;

  if (asset.kind === 'live_photo') {
    const motion =
      (asset.motionBlobHash && blobRelByHash.get(asset.motionBlobHash.toLowerCase())) ||
      asset.motionUrl;
    const still = '![' + label + '](' + (mainRel ?? asset.sourceUrl) + ')';
    return motion ? still + '\n\n[▶ ' + label + ' 动态片段](' + motion + ')' : still;
  }
  if (asset.kind === 'video' || asset.kind === 'embed') {
    if (mainRel) return `[▶ ${label}](${mainRel})`;
    if (posterRel) return `[![${label}](${posterRel})](${asset.sourceUrl})`;
    return `[▶ ${label}](${asset.sourceUrl})`;
  }
  if (asset.kind === 'audio') {
    return mainRel ? `[🔊 ${label}](${mainRel})` : `[🔊 ${label}](${asset.sourceUrl})`;
  }
  return mainRel ? `![${label}](${mainRel})` : `![${label}](${asset.sourceUrl})`;
}

function rewriteExportMediaRefs(
  markdown: string,
  mediaManifest: readonly MediaAsset[],
  blobRelByHash: ReadonlyMap<string, string>,
): string {
  if (mediaManifest.length === 0) return markdown;
  const byId = new Map(mediaManifest.map((m) => [m.id, m]));
  return replaceMarkdownMediaRefs(markdown, (mediaId, alt) => {
    const asset = byId.get(mediaId);
    return asset ? renderPortableMediaLink(asset, alt, blobRelByHash) : null;
  });
}

async function reserveUniqueBundleDir(
  absRoot: string,
  categorySegments: readonly string[],
  slug: string,
): Promise<string> {
  const parentDir = resolve(absRoot, ...categorySegments);
  if (parentDir !== absRoot && !parentDir.startsWith(absRoot + sep)) {
    throwAppError('INVALID_INPUT', 'Invalid export folder path', { retryable: false });
  }
  await mkdir(parentDir, { recursive: true });

  for (let suffix = 0; suffix < 100; suffix += 1) {
    const name = suffix === 0 ? slug : `${slug}-${String(suffix + 1)}`;
    const candidate = join(parentDir, name);
    try {
      await mkdir(candidate);
      return candidate;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
  }
  const fallback = join(parentDir, `${slug}-${randomUUID().slice(0, 8)}`);
  await mkdir(fallback);
  return fallback;
}

async function writeVerifiedFile(filePath: string, content: string | Uint8Array): Promise<void> {
  const tmpPath = `${filePath}.tmp-${randomUUID()}`;
  await writeFile(tmpPath, content);
  await rename(tmpPath, filePath);
  const info = await stat(filePath);
  if (!info.isFile() || info.size === 0 || info.size !== Buffer.byteLength(content)) {
    throwAppError('STORAGE_IO_ERROR', `Exported file verification failed: ${filePath}`, {
      retryable: false,
    });
  }
}

export async function exportDocumentsToMarkdownDir(params: {
  readonly signal?: AbortSignal;
  readonly docs: readonly LocalDocument[];
  readonly targetDir: string;
  readonly casStore: CasBlobStore;
}): Promise<MarkdownExportResult> {
  params.signal?.throwIfAborted();
  const absRoot = resolve(params.targetDir);
  await mkdir(absRoot, { recursive: true });

  let assetCount = 0;

  for (const doc of params.docs) {
    params.signal?.throwIfAborted();
    const shortId = doc.id.slice(0, 8).replace(/[^a-zA-Z0-9_-]/g, '_') || 'doc';
    const slug = `${safeSlug(doc.title)}-${shortId}`;
    const categorySegments = doc.folderPath ? doc.folderPath.split('/').filter(Boolean) : [];
    const bundleDir = await reserveUniqueBundleDir(absRoot, categorySegments, slug);

    const allHashes = new Set([
      ...doc.assetHashes,
      ...extractBlobHashesFromMarkdown(doc.contentMd),
      ...extractBlobHashesFromMediaManifest(doc.mediaManifest),
    ]);
    const replacements = new Map<string, string>();
    const blobRelByHash = new Map<string, string>();

    const assetsDir = join(bundleDir, 'assets');
    let assetsDirReady = false;
    for (const rawHash of allHashes) {
      params.signal?.throwIfAborted();
      const hash = rawHash.toLowerCase();
      const blob = await params.casStore.readBytes(hash);
      params.signal?.throwIfAborted();
      if (!blob || blob.data.byteLength === 0) {
        throwAppError(
          'STORAGE_IO_ERROR',
          '「' + doc.title + '」缺少本地附件，导出不完整。请联网同步后重试。',
        );
      }
      if (!assetsDirReady) {
        await mkdir(assetsDir, { recursive: true });
        assetsDirReady = true;
      }
      const fileName = `${hash.slice(0, 12)}.${extFromMime(blob.mimeType)}`;
      const relPath = `assets/${fileName}`;
      await writeVerifiedFile(join(assetsDir, fileName), blob.data);
      replacements.set(`blob://${hash}`, relPath);
      blobRelByHash.set(hash, relPath);
      assetCount += 1;
    }

    params.signal?.throwIfAborted();
    let bodyMd = rewriteImageUrls(doc.contentMd, replacements);
    bodyMd = rewriteExportMediaRefs(bodyMd, doc.mediaManifest, blobRelByHash);
    const fullMd = `${buildPortableFrontmatter(doc)}\n${bodyMd}\n`;
    await writeVerifiedFile(join(bundleDir, 'index.md'), fullMd);
  }

  params.signal?.throwIfAborted();
  return {
    targetDir: absRoot,
    exportedCount: params.docs.length,
    assetCount,
  };
}
