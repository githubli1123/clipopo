import type { LoggerPort } from '@clipopo/core';
import {
  evaluateVideoAutoArchive,
  MAX_CLOUD_BLOB_BYTES,
  type MediaAsset,
  type VideoClipSettings,
  type BlobDescriptor,
} from '@clipopo/shared';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { MediaMapping } from '../sync/document-assets.js';
import { DEFAULT_HARD_MEDIA_DOWNLOAD_BYTES } from '../video/safe-media-fetch.js';
import { fetchClipStream } from './clip-session.js';

type AssetKind = 'image' | 'video' | 'audio';
type Stored = BlobDescriptor | 'oversized' | null;
export type FetchAsset = (
  url: string,
  kind: AssetKind,
  referer: string,
  limit: number,
  signal: AbortSignal,
) => Promise<Stored>;

export function createAssetFetcher(logger: LoggerPort, cas: CasBlobStore): FetchAsset {
  return async (url, kind, referer, maxBytes, signal) => {
    let oversized = false;
    const result = await fetchClipStream(logger, url, referer, {
      allowVideo: kind !== 'image',
      kind,
      maxBytes,
      signal,
      onFailure: (detail) => {
        oversized = detail.reason === 'empty_or_too_large';
      },
    });
    signal.throwIfAborted();
    if (!result) return oversized ? 'oversized' : null;
    const stored = await cas.ingest({ kind: 'byte_stream', ...result });
    signal.throwIfAborted();
    if (stored.ok) return stored.value;
    if (stored.error.cause instanceof RangeError) return 'oversized';
    logger.warn('clip asset could not be cached', { kind, code: stored.error.code });
    return null;
  };
}

export async function archiveMediaAssets(
  work: readonly MediaAsset[],
  fetchAsset: FetchAsset,
  referer: string,
  settings: VideoClipSettings,
  signal: AbortSignal,
) {
  const cache = new Map<string, Promise<Stored>>();
  const mappings: MediaMapping[] = [];
  const manifest: MediaAsset[] = [];
  const count = work.filter(
    (m) => (m.kind === 'video' || m.kind === 'embed') && m.role !== 'decorative',
  ).length;
  const limit = Math.min(
    settings.safetyValves.maxAutoArchiveBytes,
    DEFAULT_HARD_MEDIA_DOWNLOAD_BYTES,
  );
  const store = async (
    asset: MediaAsset,
    url: string,
    kind: AssetKind,
    slot: 'main' | 'poster' | 'motion' = 'main',
  ) => {
    signal.throwIfAborted();
    const key = kind + ':' + url;
    const result =
      cache.get(key) ??
      fetchAsset(
        url,
        kind,
        referer,
        kind === 'image' ? Math.max(MAX_CLOUD_BLOB_BYTES, limit) : limit,
        signal,
      );
    cache.set(key, result);
    const file = await result;
    signal.throwIfAborted();
    if (!file || file === 'oversized')
      return { hash: null, failed: !file, confirm: file === 'oversized' };
    if (file.byteSize <= MAX_CLOUD_BLOB_BYTES) return { hash: file.hash };
    mappings.push({
      id: slot === 'main' ? asset.id : slot + ':' + asset.id,
      sourceUrl: url,
      hash: file.hash,
    });
    return { hash: null };
  };
  for (const item of work) {
    signal.throwIfAborted();
    const asset = { ...item };
    // Only upload bytes retrieved for this claim. A server-provided hash cannot select a local file.
    delete asset.blobHash;
    delete asset.motionBlobHash;
    delete asset.posterBlobHash;
    manifest.push(asset);
    if (asset.kind === 'image' || asset.kind === 'live_photo') {
      const still = await store(asset, asset.sourceUrl, 'image');
      asset.blobHash = still.hash;
      asset.status = still.hash
        ? 'local'
        : still.failed || still.confirm
          ? 'failed'
          : 'remote_only';
      if (asset.kind === 'live_photo') {
        const motion = asset.motionUrl
          ? await store(asset, asset.motionUrl, 'video', 'motion')
          : null;
        asset.posterBlobHash = still.hash;
        asset.motionBlobHash = motion?.hash ?? null;
        if (!motion || motion.failed || motion.confirm) asset.archiveState = 'failed';
      }
      continue;
    }
    const poster = asset.posterUrl ? await store(asset, asset.posterUrl, 'image', 'poster') : null;
    if (poster?.hash) asset.posterBlobHash = poster.hash;
    // The cleaner keeps the page URL in place of an unresolved player source.
    if (asset.kind === 'video' && asset.archiveState === 'failed') continue;
    const action = evaluateVideoAutoArchive({
      preset: settings.preset,
      role: asset.role ?? 'content',
      contentVideoCountInPage: count,
      durationSec: asset.durationSec,
      valves: settings.safetyValves,
    }).action;
    asset.status = 'remote_only';
    asset.archiveState = action === 'needs_confirm' ? 'needs_confirm' : 'metadata_only';
    if (asset.kind !== 'embed' && (action === 'archive' || action === 'skip_decorative')) {
      const source = await store(asset, asset.sourceUrl, asset.kind);
      asset.blobHash = source.hash;
      if (source.hash) {
        asset.status = 'local';
        asset.archiveState = 'archived';
      } else if (source.confirm) asset.archiveState = 'needs_confirm';
      else if (source.failed) asset.status = asset.archiveState = 'failed';
    }
    if (poster?.failed || poster?.confirm) asset.archiveState = 'failed';
  }
  return { manifest, mappings };
}
