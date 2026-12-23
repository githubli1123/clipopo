import {
  formatBlobUri,
  sanitizeDiagnosticUrl,
  type CleanResult,
  type MediaArchiveFailureItem,
  type MediaAsset,
} from '@clipopo/shared';
import { toByteStream, type CasBlobStore } from '../storage/cas-blob-store.js';
import type { MediaFetchFailureDetail } from './clip-session.js';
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
  onFailure?: (failure: MediaFetchFailureDetail) => void,
): Promise<string | null> {
  let fetchFailure: MediaFetchFailureDetail | undefined;
  const captureFailure = (detail: MediaFetchFailureDetail): void => {
    fetchFailure = detail;
  };
  const fetched = allowVideo
    ? await imageFetcher.fetchMedia?.(url, refererUrl, {
        allowVideo: true,
        ...(onFailure ? { onFailure: captureFailure } : {}),
      })
    : onFailure
      ? await imageFetcher.fetchImage(url, refererUrl, { onFailure: captureFailure })
      : await imageFetcher.fetchImage(url, refererUrl);
  if (!fetched) {
    onFailure?.(fetchFailure ?? { reason: 'network_error', attempts: 1 });
    return null;
  }
  const ingested = await casStore.ingest({
    kind: 'byte_stream',
    mimeType: fetched.mimeType,
    stream: toByteStream(fetched.data),
  });
  if (!ingested.ok) {
    onFailure?.({ reason: 'cas_error', attempts: 1 });
    return null;
  }
  return ingested.value.hash;
}

export async function archiveMediaAssets(
  cleanResult: OkCleanResult,
  imageFetcher: ImageFetcher,
  casStore: CasBlobStore,
  refererUrl?: string,
  onMediaFailure?: (item: MediaArchiveFailureItem) => void,
): Promise<ArchivedMediaResult> {
  const manifest = cleanResult.media.map((item) => ({ ...item }));
  const replacements = new Map<string, string>();
  const assetHashes = new Set<string>();
  const cachedByUrl = new Map<string, Promise<string | null>>();

  const getOrFetchHash = (
    url: string,
    kind: string,
    allowVideo = false,
  ): Promise<string | null> => {
    const cacheKey = `${allowVideo ? 'v:' : 'i:'}${url}`;
    const existing = cachedByUrl.get(cacheKey);
    if (existing) {
      return existing;
    }
    const task = fetchToCas(
      url,
      refererUrl,
      imageFetcher,
      casStore,
      allowVideo,
      onMediaFailure
        ? (detail) => {
            onMediaFailure({
              url: sanitizeDiagnosticUrl(url),
              kind,
              reason: detail.reason,
              ...(detail.httpStatus !== undefined ? { httpStatus: detail.httpStatus } : {}),
              attempts: detail.attempts,
            });
          }
        : undefined,
    );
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
        const hash = await getOrFetchHash(item.sourceUrl, 'image');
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
        const photoHash = await getOrFetchHash(item.sourceUrl, 'live_photo', false);
        const motionHash =
          item.motionUrl && imageFetcher.fetchMedia
            ? await getOrFetchHash(item.motionUrl, 'live_photo_motion', true)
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
        const posterHash = item.posterUrl ? await getOrFetchHash(item.posterUrl, 'poster') : null;
        if (posterHash) {
          assetHashes.add(posterHash);
        }
        if (item.role === 'decorative' && imageFetcher.fetchMedia) {
          const videoHash = await getOrFetchHash(item.sourceUrl, 'decorative_video', true);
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
