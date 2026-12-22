import { formatBlobUri, type CleanResult, type MediaAsset } from '@clipopo/shared';
import { toByteStream, type CasBlobStore } from '../storage/cas-blob-store.js';
import type { ImageFetcher } from './electron-capturer.js';

export interface ArchivedMediaResult {
  readonly replacements: Map<string, string>;
  readonly assetHashes: string[];
  readonly mediaManifest: MediaAsset[];
}

type OkCleanResult = Extract<CleanResult, { status: 'ok' }>;

async function fetchToCas(
  url: string,
  refererUrl: string | undefined,
  imageFetcher: ImageFetcher,
  casStore: CasBlobStore,
  allowVideo = false,
): Promise<string | null> {
  const fetched = allowVideo
    ? await imageFetcher.fetchMedia?.(url, refererUrl, { allowVideo: true })
    : await imageFetcher.fetchImage(url, refererUrl);
  if (!fetched) {
    return null;
  }
  const ingested = await casStore.ingest({
    kind: 'byte_stream',
    mimeType: fetched.mimeType,
    stream: toByteStream(fetched.data),
  });
  return ingested.ok ? ingested.value.hash : null;
}

export async function archiveMediaAssets(
  cleanResult: OkCleanResult,
  imageFetcher: ImageFetcher,
  casStore: CasBlobStore,
  refererUrl?: string,
): Promise<ArchivedMediaResult> {
  const manifest = cleanResult.media.map((item) => ({ ...item }));
  const replacements = new Map<string, string>();
  const assetHashes = new Set<string>();
  const cachedByUrl = new Map<string, Promise<string | null>>();

  const getOrFetchHash = (url: string, allowVideo = false): Promise<string | null> => {
    const cacheKey = `${allowVideo ? 'v:' : 'i:'}${url}`;
    const existing = cachedByUrl.get(cacheKey);
    if (existing) {
      return existing;
    }
    const task = fetchToCas(url, refererUrl, imageFetcher, casStore, allowVideo);
    cachedByUrl.set(cacheKey, task);
    return task;
  };

  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < manifest.length) {
      const idx = cursor++;
      const item = manifest[idx];
      if (!item) {
        continue;
      }

      if (item.kind === 'image') {
        const hash = await getOrFetchHash(item.sourceUrl);
        if (hash) {
          replacements.set(item.sourceUrl, formatBlobUri(hash));
          assetHashes.add(hash);
          manifest[idx] = { ...item, blobHash: hash, status: 'local' };
        } else {
          manifest[idx] = { ...item, status: 'failed' };
        }
        continue;
      }

      if (item.kind === 'live_photo') {
        const photoHash = await getOrFetchHash(item.sourceUrl, false);
        const motionHash =
          item.motionUrl && imageFetcher.fetchMedia
            ? await getOrFetchHash(item.motionUrl, true)
            : null;
        if (photoHash) assetHashes.add(photoHash);
        if (motionHash) assetHashes.add(motionHash);
        manifest[idx] = {
          ...item,
          blobHash: photoHash ?? null,
          posterBlobHash: photoHash ?? null,
          motionBlobHash: motionHash ?? null,
          status: photoHash ? 'local' : 'failed',
        };
        continue;
      }

      if (item.kind === 'video') {
        const posterHash = item.posterUrl ? await getOrFetchHash(item.posterUrl) : null;
        if (posterHash) {
          assetHashes.add(posterHash);
        }
        if (item.role === 'decorative' && imageFetcher.fetchMedia) {
          const videoHash = await getOrFetchHash(item.sourceUrl, true);
          if (videoHash) {
            assetHashes.add(videoHash);
            manifest[idx] = {
              ...item,
              blobHash: videoHash,
              ...(posterHash ? { posterBlobHash: posterHash } : {}),
              status: 'local',
              archiveState: 'archived',
            };
            continue;
          }
        }
        if (posterHash) {
          manifest[idx] = { ...item, posterBlobHash: posterHash };
        }
      }
    }
  }

  const workersCount = Math.min(4, Math.max(1, manifest.length));
  await Promise.all(Array.from({ length: workersCount }, () => worker()));

  return {
    replacements,
    assetHashes: [...assetHashes],
    mediaManifest: manifest,
  };
}
