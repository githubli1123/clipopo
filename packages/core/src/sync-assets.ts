import { toAppException, type BlobHash, type CloudDocument } from '@clipopo/shared';
import type { LoggerPort } from './ports.js';
import type { SyncBlobStorePort, SyncCloudClientPort, SyncSession } from './sync-ports.js';

export async function cacheRemoteDocAssets(
  deps: {
    readonly blobStore: SyncBlobStorePort;
    readonly cloudClient: SyncCloudClientPort;
    readonly logger: LoggerPort;
  },
  session: SyncSession,
  remoteDoc: CloudDocument,
  assertActive: () => void,
): Promise<boolean> {
  if (remoteDoc.deletedAt !== null) return false;
  let recovered = false;
  const { blobStore, cloudClient, logger } = deps;
  // Only fetch hashes verified by the server. A local player may have additional cached videos.
  for (const hash of remoteDoc.assetHashes) {
    const existing = await blobStore.has(hash as BlobHash);
    assertActive();
    if (!existing.ok) throw toAppException(existing.error);
    if (existing.value) continue;
    const download = await cloudClient.downloadBlob(session, hash);
    assertActive();
    if (!download.ok) {
      if (download.error.code === 'UNAUTHORIZED') throw toAppException(download.error);
      logger.warn('failed to download remote blob', { hash, message: download.error.message });
      continue;
    }
    const stored = await blobStore.ingestBytes(download.value.data, download.value.mimeType);
    assertActive();
    if (stored.ok) {
      recovered = true;
    } else {
      logger.warn('failed to cache remote blob', { hash, message: stored.error.message });
    }
  }
  return recovered;
}
