import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, resolve, sep } from 'node:path';
import { formatBlobUri, MAX_CLOUD_BLOB_BYTES } from '@clipopo/shared';
import { toByteStream, type CasBlobStore } from '../storage/cas-blob-store.js';
import { guessMimeFromPath } from '../storage/mime.js';

const SUPPORTED_IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.svg',
  '.bmp',
  '.ico',
]);

const REMOTE_OR_SPECIAL_PREFIX_RE = /^(?:https?:|data:|blob:|media:|mailto:|#)/i;
const COMMONMARK_IMAGE_RE =
  /!\[([^\]]*)\]\(\s*(?:<([^>\r\n]+)>|([^\s)\r\n]+))(?:\s+("[^"]*"|'[^']*'))?\s*\)/g;
const WIKILINK_IMAGE_RE = /!\[\[([^\]\r\n]+)\]\]/g;

export interface ImportAssetContext {
  readonly realImportRoot: string;
  readonly filenameIndex: ReadonlyMap<string, readonly string[]>;
  readonly casStore: CasBlobStore;
  readonly ingestedByRealPath: Map<string, string>;
}

function safeDecodeTarget(raw: string): string {
  const withoutFragment = raw.split('#')[0]?.split('?')[0] ?? raw;
  try {
    return decodeURIComponent(withoutFragment);
  } catch {
    return withoutFragment;
  }
}

async function resolveContainedFile(
  candidatePath: string,
  realImportRoot: string,
): Promise<string | null> {
  let realCandidate: string;
  try {
    realCandidate = await realpath(candidatePath);
  } catch {
    return null;
  }
  if (realCandidate !== realImportRoot && !realCandidate.startsWith(realImportRoot + sep)) {
    return null;
  }
  try {
    const info = await stat(realCandidate);
    if (!info.isFile() || info.size <= 0 || info.size > MAX_CLOUD_BLOB_BYTES) {
      return null;
    }
    return realCandidate;
  } catch {
    return null;
  }
}

async function findLocalImagePath(
  rawTarget: string,
  mdFilePath: string,
  ctx: ImportAssetContext,
): Promise<string | null> {
  const decoded = safeDecodeTarget(rawTarget.trim());
  if (!decoded || REMOTE_OR_SPECIAL_PREFIX_RE.test(decoded)) {
    return null;
  }
  const ext = extname(decoded).toLowerCase();
  if (!SUPPORTED_IMAGE_EXTS.has(ext)) {
    return null;
  }

  const mdDir = dirname(mdFilePath);
  const directCandidates = [
    resolve(mdDir, decoded),
    resolve(mdDir, 'assets', decoded),
    resolve(ctx.realImportRoot, decoded),
    resolve(ctx.realImportRoot, 'assets', decoded),
    resolve(ctx.realImportRoot, 'attachments', decoded),
  ];

  for (const candidate of directCandidates) {
    const found = await resolveContainedFile(candidate, ctx.realImportRoot);
    if (found) return found;
  }

  // Obsidian bare filename fallback (e.g. ![[screenshot.png]])
  const key = basename(decoded).toLowerCase();
  const indexed = ctx.filenameIndex.get(key);
  if (indexed && indexed.length === 1 && indexed[0]) {
    return resolveContainedFile(indexed[0], ctx.realImportRoot);
  }
  return null;
}

async function ingestLocalImage(
  realFilePath: string,
  ctx: ImportAssetContext,
): Promise<{ readonly hash: string; readonly newlyIngested: boolean } | null> {
  const cached = ctx.ingestedByRealPath.get(realFilePath);
  if (cached) {
    return { hash: cached, newlyIngested: false };
  }
  const bytes = new Uint8Array(await readFile(realFilePath));
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_CLOUD_BLOB_BYTES) {
    return null;
  }
  const mimeType = guessMimeFromPath(realFilePath);
  if (!mimeType.startsWith('image/')) {
    return null;
  }
  const ingested = await ctx.casStore.ingest({
    kind: 'byte_stream',
    mimeType,
    stream: toByteStream(bytes),
  });
  if (!ingested.ok) {
    return null;
  }
  ctx.ingestedByRealPath.set(realFilePath, ingested.value.hash);
  return { hash: ingested.value.hash, newlyIngested: true };
}

export async function rewriteAndIngestMarkdownImages(
  bodyMd: string,
  mdFilePath: string,
  ctx: ImportAssetContext,
): Promise<{
  readonly contentMd: string;
  readonly assetHashes: readonly string[];
  readonly ingestedCount: number;
}> {
  const hashes = new Set<string>();
  let ingestedCount = 0;

  const replaceAsync = async (
    input: string,
    regex: RegExp,
    replacer: (match: RegExpExecArray) => Promise<string>,
  ): Promise<string> => {
    const parts: string[] = [];
    let lastIndex = 0;
    regex.lastIndex = 0;
    let m: RegExpExecArray | null = regex.exec(input);
    while (m) {
      parts.push(input.slice(lastIndex, m.index));
      parts.push(await replacer(m));
      lastIndex = m.index + m[0].length;
      m = regex.exec(input);
    }
    parts.push(input.slice(lastIndex));
    return parts.join('');
  };

  let nextMd = await replaceAsync(bodyMd, COMMONMARK_IMAGE_RE, async (m) => {
    const alt = m[1] ?? '';
    const target = m[2] ?? m[3] ?? '';
    const titleSuffix = m[4] ? ` ${m[4]}` : '';
    const realFile = await findLocalImagePath(target, mdFilePath, ctx);
    if (!realFile) return m[0];
    const res = await ingestLocalImage(realFile, ctx);
    if (!res) return m[0];
    hashes.add(res.hash);
    if (res.newlyIngested) ingestedCount += 1;
    return `![${alt}](${formatBlobUri(res.hash)}${titleSuffix})`;
  });

  nextMd = await replaceAsync(nextMd, WIKILINK_IMAGE_RE, async (m) => {
    const inner = (m[1] ?? '').trim();
    const pipeIdx = inner.indexOf('|');
    const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const altRaw = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : basename(target);
    const alt = /^\d+(?:x\d+)?$/.test(altRaw) ? basename(target) : altRaw;
    const realFile = await findLocalImagePath(target, mdFilePath, ctx);
    if (!realFile) return m[0];
    const res = await ingestLocalImage(realFile, ctx);
    if (!res) return m[0];
    hashes.add(res.hash);
    if (res.newlyIngested) ingestedCount += 1;
    return `![${alt}](${formatBlobUri(res.hash)})`;
  });

  return {
    contentMd: nextMd,
    assetHashes: [...hashes],
    ingestedCount,
  };
}
