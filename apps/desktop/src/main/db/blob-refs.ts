import {
  collectDocumentAssetHashes,
  extractBlobHashesFromMarkdown,
  extractBlobHashesFromMediaManifest,
  MediaAssetSchema,
  type MediaAsset,
} from '@clipopo/shared';
import { z } from 'zod';

export { extractBlobHashesFromMarkdown, extractBlobHashesFromMediaManifest };

const MediaManifestArraySchema = z.array(MediaAssetSchema);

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
  return collectDocumentAssetHashes(explicit, markdown, mediaManifest);
}
