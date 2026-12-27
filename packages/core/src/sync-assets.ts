import {
  AppException,
  BLOB_CHECK_MAX_HASHES,
  type BlobHash,
  type CloudDocument,
} from '@clipopo/shared';
import type { LoggerPort } from './ports.js';
import { chunkArray, collectUniqueDocHashes } from './sync-batch.js';
import type {
  SyncBlobStorePort,
  SyncCloudClientPort,
  SyncLocalDocument,
  SyncSession,
} from './sync-ports.js';

export interface SyncAssetDeps {
  readonly blobStore: SyncBlobStorePort;
  readonly cloudClient: SyncCloudClientPort;
  readonly logger: LoggerPort;
  readonly maxCloudBlobBytes: number;
}

export async function uploadMissingAssetsForDocs(
  deps: SyncAssetDeps,
  session: SyncSession,
  docs: readonly SyncLocalDocument[],
  assertActive: () => void,
): Promise<void> {
  const uniqueHashes = collectUniqueDocHashes(docs);
  if (uniqueHashes.length === 0) {
    return;
  }

  const eligibleHashes: string[] = [];
  for (const hash of uniqueHashes) {
    const size = await deps.blobStore.getBlobSize(hash);
    if (size !== null && size > deps.maxCloudBlobBytes) {
      deps.logger.info('skipping large local blob upload above cloud limit', {
        hash,
        byteSize: size,
        maxCloudBlobBytes: deps.maxCloudBlobBytes,
      });
      continue;
    }
    eligibleHashes.push(hash);
  }

  for (const hashChunk of chunkArray(eligibleHashes, BLOB_CHECK_MAX_HASHES)) {
    assertActive();
    const checkRes = await deps.cloudClient.checkBlobs(session, hashChunk);
    if (!checkRes.ok) {
      throw new AppException(checkRes.error);
    }
    for (const missingHash of checkRes.value.missing) {
      const localBlob = await deps.blobStore.readBytes(missingHash);
      if (!localBlob) {
        continue;
      }
      assertActive();
      const upRes = await deps.cloudClient.uploadBlob(
        session,
        missingHash,
        localBlob.data,
        localBlob.mimeType,
      );
      if (!upRes.ok) {
        throw new AppException(upRes.error);
      }
    }
  }
}

export async function cacheRemoteDocAssets(
  deps: Pick<SyncAssetDeps, 'blobStore' | 'cloudClient' | 'logger'>,
  session: SyncSession,
  remoteDoc: CloudDocument,
  assertActive: () => void,
): Promise<void> {
  if (remoteDoc.deletedAt !== null) {
    return;
  }
  for (const hash of remoteDoc.assetHashes) {
    const existsRes = await deps.blobStore.has(hash as BlobHash);
    if (existsRes.ok && existsRes.value) {
      continue;
    }
    assertActive();
    const dlRes = await deps.cloudClient.downloadBlob(session, hash);
    if (!dlRes.ok) {
      if (dlRes.error.code === 'UNAUTHORIZED') {
        throw new AppException(dlRes.error);
      }
      deps.logger.warn('failed to download remote blob', { hash, message: dlRes.error.message });
      continue;
    }
    assertActive();
    await deps.blobStore.ingestBytes(dlRes.value.data, dlRes.value.mimeType);
  }
}
