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

const REMOTE_OR_SPECIAL_PREFIX_RE = /^(?:https?:|\/\/|data:|blob:|media:|mailto:|#)/i;
const AUDIO_VIDEO = /^\.(?:m4[av]|mp[34]|aac|flac|wav|avi|mkv|mov|webm|ogg|opus|m3u8)$/i;
const COMMONMARK_MEDIA_RE =
  /!?\[([^[\]\r\n]*)\]\(\s*(?:<([^>\r\n]+)>|([^\s)\r\n]+))(?:\s+("[^"]*"|'[^']*'))?\s*\)/g;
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
  const inside = (path: string) => path.startsWith(realImportRoot + sep);
  if (!inside(candidatePath)) throw new Error('路径超出导入目录');
  let realCandidate: string;
  try {
    realCandidate = await realpath(candidatePath);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw cause;
  }
  if (!inside(realCandidate)) throw new Error('链接指向导入目录外');
  const info = await stat(realCandidate);
  if (!info.isFile()) throw new Error('路径不是文件');
  if (!info.size) throw new Error('空文件');
  if (info.size > MAX_CLOUD_BLOB_BYTES) throw new Error('超过图片大小上限 25 MiB');
  return realCandidate;
}

async function findLocalImagePath(
  decoded: string,
  mdFilePath: string,
  ctx: ImportAssetContext,
): Promise<string> {
  const mdDir = dirname(mdFilePath);
  const candidates = new Set([resolve(mdDir, decoded)]);
  const bare = basename(decoded) === decoded;
  if (bare) {
    candidates.add(resolve(mdDir, 'assets', decoded));
    candidates.add(resolve(ctx.realImportRoot, decoded));
    candidates.add(resolve(ctx.realImportRoot, 'assets', decoded));
    candidates.add(resolve(ctx.realImportRoot, 'attachments', decoded));
  } else if (!decoded.startsWith('.')) candidates.add(resolve(ctx.realImportRoot, decoded));
  for (const path of candidates) {
    const found = await resolveContainedFile(path, ctx.realImportRoot);
    if (found) return found;
  }
  const indexed = bare ? ctx.filenameIndex.get(decoded.toLowerCase()) : undefined;
  if (indexed && indexed.length > 1) throw new Error('存在多个同名附件，请指定相对路径');
  const found = indexed?.[0] && (await resolveContainedFile(indexed[0], ctx.realImportRoot));
  if (!found) throw new Error('找不到附件');
  return found;
}

async function ingestLocalImage(
  realFilePath: string,
  ctx: ImportAssetContext,
): Promise<{ readonly hash: string; readonly newlyIngested: boolean }> {
  const cached = ctx.ingestedByRealPath.get(realFilePath);
  if (cached) {
    return { hash: cached, newlyIngested: false };
  }
  const bytes = new Uint8Array(await readFile(realFilePath));
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_CLOUD_BLOB_BYTES) {
    throw new Error('图片为空或过大');
  }
  const mimeType = guessMimeFromPath(realFilePath);
  if (!mimeType.startsWith('image/')) {
    throw new Error('不支持的图片类型');
  }
  const ingested = await ctx.casStore.ingest({
    kind: 'byte_stream',
    mimeType,
    stream: toByteStream(bytes),
  });
  if (!ingested.ok) {
    throw new Error(ingested.error.message);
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
  readonly issues: string[];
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
    for (const m of input.matchAll(regex)) {
      parts.push(input.slice(lastIndex, m.index));
      parts.push(await replacer(m));
      lastIndex = m.index + m[0].length;
    }
    parts.push(input.slice(lastIndex));
    return parts.join('');
  };

  const issues = new Set<string>();
  async function rewrite(raw: string, target: string, alt: string, suffix = '') {
    const decoded = safeDecodeTarget(target.trim());
    if (!decoded || REMOTE_OR_SPECIAL_PREFIX_RE.test(decoded)) return raw;
    const ext = extname(decoded).toLowerCase();
    if (AUDIO_VIDEO.test(ext)) {
      issues.add(target + '（音视频仅保留原链接）');
      return raw;
    }
    if (!raw.startsWith('!')) return raw;
    try {
      if (!SUPPORTED_IMAGE_EXTS.has(ext)) throw new Error('不支持的附件格式');
      const file = await findLocalImagePath(decoded, mdFilePath, ctx);
      const res = await ingestLocalImage(file, ctx);
      hashes.add(res.hash);
      if (res.newlyIngested) ingestedCount++;
      return '![' + alt + '](' + formatBlobUri(res.hash) + suffix + ')';
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : '读取附件失败';
      issues.add(target + '（' + reason + '）');
      return raw;
    }
  }
  let nextMd = await replaceAsync(bodyMd, COMMONMARK_MEDIA_RE, (m) =>
    rewrite(m[0], m[2] ?? m[3] ?? '', m[1] ?? '', m[4] ? ' ' + m[4] : ''),
  );

  nextMd = await replaceAsync(nextMd, WIKILINK_IMAGE_RE, (m) => {
    const inner = (m[1] ?? '').trim();
    const pipeIdx = inner.indexOf('|');
    const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const altRaw = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : basename(target);
    const alt = /^\d+(?:x\d+)?$/.test(altRaw) ? basename(target) : altRaw;
    return rewrite(m[0], target, alt);
  });

  return { contentMd: nextMd, assetHashes: [...hashes], ingestedCount, issues: [...issues] };
}
