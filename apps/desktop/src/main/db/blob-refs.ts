import { MediaAssetSchema, type MediaAsset } from '@clipopo/shared';
import { z } from 'zod';

const BLOB_URI_PATTERN = /blob:\/\/(?:blob\/)?([0-9a-f]{64})/gi;
const MediaManifestArraySchema = z.array(MediaAssetSchema);

export function extractBlobHashesFromMarkdown(markdown: string): string[] {
  const hashes = new Set<string>();
  for (const match of markdown.matchAll(BLOB_URI_PATTERN)) {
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

export function parseMediaManifestJson(raw: unknown): MediaAsset[] {
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return [];
    }
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  const parsed = MediaManifestArraySchema.safeParse(candidate);
  return parsed.success ? parsed.data : [];
}

export function mergeDocumentAssetHashes(
  explicit: readonly string[] | undefined,
  markdown: string,
  mediaManifest: readonly MediaAsset[] = [],
): readonly string[] {
  const fromMd = extractBlobHashesFromMarkdown(markdown);
  const fromManifest = extractBlobHashesFromMediaManifest(mediaManifest);
  return [
    ...new Set([...(explicit ?? []).map((h) => h.toLowerCase()), ...fromMd, ...fromManifest]),
  ];
}
