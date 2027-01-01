import {
  BLOB_CHECK_MAX_HASHES,
  collectDocumentAssetHashes,
  MAX_CLOUD_BLOB_BYTES,
  throwAppError,
  toAppException,
  type DocumentMediaItemPatch,
  type MediaAsset,
} from '@clipopo/shared';
import type { DesktopAuthSession } from '../db/types.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { CloudApiClient } from './cloud-client.js';

export type WriteScope = { session: DesktopAuthSession; signal: AbortSignal };
export type MediaMapping = Pick<MediaAsset, 'id' | 'sourceUrl'> & { hash: string | null };

export async function prepareDocumentAssets(
  cloud: Pick<CloudApiClient, 'checkBlobs' | 'uploadBlob'>,
  cas: Pick<CasBlobStore, 'getBlobSize' | 'readBytes'>,
  { session, signal }: WriteScope,
  assets: readonly MediaAsset[],
  contentMd: string,
  explicit?: readonly string[],
) {
  const mappings: MediaMapping[] = [];
  const large = new Set<string>();
  const manifest: MediaAsset[] = [];
  for (const asset of assets) {
    const hash = asset.blobHash;
    if (
      hash &&
      (asset.kind === 'video' || asset.kind === 'audio' || asset.kind === 'embed') &&
      ((await cas.getBlobSize(hash)) ?? 0) > MAX_CLOUD_BLOB_BYTES
    ) {
      mappings.push({ id: asset.id, sourceUrl: asset.sourceUrl, hash });
      large.add(hash);
      manifest.push({
        ...asset,
        blobHash: null,
        status: 'remote_only',
        archiveState: 'metadata_only',
      });
    } else {
      manifest.push(asset);
    }
  }
  const hashes = collectDocumentAssetHashes(
    explicit?.filter((hash) => !large.has(hash)),
    contentMd,
    manifest,
  );
  for (let i = 0; i < hashes.length; i += BLOB_CHECK_MAX_HASHES) {
    signal.throwIfAborted();
    const checked = await cloud.checkBlobs(session, hashes.slice(i, i + BLOB_CHECK_MAX_HASHES));
    if (!checked.ok) throw toAppException(checked.error);
    for (const hash of checked.value.missing) {
      signal.throwIfAborted();
      if (!hashes.includes(hash)) throwAppError('INVALID_INPUT', '服务器请求了本文未引用的附件');
      const size = await cas.getBlobSize(hash);
      if (size === null) throwAppError('STORAGE_IO_ERROR', '未找到要上传的本地附件');
      if (size > MAX_CLOUD_BLOB_BYTES)
        throwAppError('INVALID_INPUT', '单个图片附件不能超过 25 MiB');
      const file = await cas.readBytes(hash);
      if (!file) throwAppError('STORAGE_IO_ERROR', '无法读取要上传的本地附件');
      signal.throwIfAborted();
      const uploaded = await cloud.uploadBlob(session, hash, file.data, file.mimeType);
      if (!uploaded.ok) throw toAppException(uploaded.error);
    }
  }
  signal.throwIfAborted();
  return { manifest, hashes, mappings };
}

export function mediaChanges(before: MediaAsset, after: MediaAsset): DocumentMediaItemPatch {
  const patch: DocumentMediaItemPatch = { mediaId: after.id };
  const keys = [
    'blobHash',
    'posterBlobHash',
    'motionBlobHash',
    'status',
    'archiveState',
    'title',
    'mimeType',
    'durationSec',
    'width',
    'height',
    'posterUrl',
  ] as const;
  for (const key of keys) {
    if (after[key] !== undefined && after[key] !== before[key])
      Object.assign(patch, { [key]: after[key] });
  }
  if (patch.blobHash !== undefined && ['video', 'embed', 'audio'].includes(before.kind))
    patch.expectedBlobHash = before.blobHash ?? null;
  return patch;
}
