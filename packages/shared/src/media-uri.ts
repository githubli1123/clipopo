import type { MediaAsset } from './clip.js';

export const MAX_CLOUD_BLOB_BYTES = 25 * 1024 * 1024;

const BLOB_URI_EXACT_RE = /^blob:\/\/([0-9a-f]{64})$/i;
const CLIPOPO_BLOB_URI_EXACT_RE = /^clipopo-blob:\/\/(?:blob\/)?([0-9a-f]{64})\/?$/i;
const BLOB_URI_GLOBAL_RE = /blob:\/\/(?:blob\/)?([0-9a-f]{64})/gi;
const MEDIA_REF_EXACT_RE = /^media:\/\/([a-z0-9_-]+)$/i;
const MARKDOWN_MEDIA_REF_RE = /!\[([^\]]*)\]\(media:\/\/([^)\s]+)\)/g;

export function parseBlobUriHash(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  const match = BLOB_URI_EXACT_RE.exec(trimmed) ?? CLIPOPO_BLOB_URI_EXACT_RE.exec(trimmed);
  return match?.[1] ? match[1].toLowerCase() : null;
}

export function parseMediaRefId(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const match = MEDIA_REF_EXACT_RE.exec(raw.trim());
  return match?.[1] ?? null;
}

export function formatBlobUri(hash: string): string {
  return `blob://${hash.toLowerCase()}`;
}

export function formatClipopoBlobUri(hash: string): string {
  return `clipopo-blob://blob/${hash.toLowerCase()}`;
}

export function extractBlobHashesFromMarkdown(markdown: string): string[] {
  const hashes = new Set<string>();
  for (const match of markdown.matchAll(BLOB_URI_GLOBAL_RE)) {
    const hex = match[1]?.toLowerCase();
    if (hex) {
      hashes.add(hex);
    }
  }
  return [...hashes];
}

export function extractBlobHashesFromMediaManifest(media: readonly MediaAsset[]): string[] {
  const hashes = new Set<string>();
  for (const item of media) {
    for (const h of [item.blobHash, item.posterBlobHash, item.motionBlobHash]) {
      if (h) {
        hashes.add(h.toLowerCase());
      }
    }
  }
  return [...hashes];
}

export function collectDocumentAssetHashes(
  explicit: readonly string[] | undefined,
  markdown: string,
  mediaManifest: readonly MediaAsset[] = [],
): string[] {
  const fromMd = extractBlobHashesFromMarkdown(markdown);
  const fromManifest = extractBlobHashesFromMediaManifest(mediaManifest);
  return [
    ...new Set([...(explicit ?? []).map((h) => h.toLowerCase()), ...fromMd, ...fromManifest]),
  ];
}

export function replaceMarkdownMediaRefs(
  markdown: string,
  replacer: (mediaId: string, alt: string, rawMatch: string) => string | null | undefined,
): string {
  if (!markdown.includes('media://')) {
    return markdown;
  }
  return markdown.replace(
    MARKDOWN_MEDIA_REF_RE,
    (rawMatch, alt: string, mediaId: string) => replacer(mediaId, alt, rawMatch) ?? rawMatch,
  );
}

/**
 * Replace image URLs in Markdown image syntax `![alt](url)` using the provided replacement map.
 * Used in two-phase clipping to rewrite `https://...` image URLs to `blob://<sha256>` or relative paths.
 */
export function rewriteImageUrls(
  markdown: string,
  replacements: ReadonlyMap<string, string>,
): string {
  if (replacements.size === 0) {
    return markdown;
  }
  return markdown.replace(
    /!\[([^\]]*)\]\(([^)\s]+)\)/g,
    (match, alt: string, rawTarget: string) => {
      const decoded = rawTarget.replace(/%28/g, '(').replace(/%29/g, ')');
      const replacement = replacements.get(rawTarget) ?? replacements.get(decoded);
      if (!replacement) {
        return match;
      }
      return `![${alt}](${replacement})`;
    },
  );
}
