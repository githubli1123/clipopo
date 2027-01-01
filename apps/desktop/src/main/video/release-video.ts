import {
  createAppError,
  err,
  ok,
  type AppError,
  type BlobHash,
  type Result,
} from '@clipopo/shared';
import type { LocalDocument } from '../db/types.js';
import { workspaceKey } from '../db/workspace.js';
import { reclaimUnreferencedBlobsNow } from '../storage/blob-gc.js';
import { releasedMediaKey } from './job-playback.js';
import type { RemoteVideoRunnerDeps } from './remote-video-types.js';

export interface ReleaseVideoInput {
  readonly docId: string;
  readonly mediaId: string;
  readonly expectedHash: string;
  readonly action: 'local' | 'cloud';
}

export async function releaseArchivedVideoFromDocument(
  deps: Pick<RemoteVideoRunnerDeps, 'localStore' | 'casStore' | 'documents' | 'logger'>,
  input: ReleaseVideoInput,
): Promise<Result<LocalDocument, AppError>> {
  const { localStore: store, casStore } = deps;
  const session = store.requireAuthSession();
  const signal = store.workspaceSignal;
  const { docId, mediaId, expectedHash: hash } = input;
  const doc = store.getDocument(docId);
  const asset = doc?.mediaManifest.find((m) => m.id === mediaId);
  const cloud = store.getCloudDocument(docId)?.mediaManifest.find((m) => m.id === mediaId);
  if (!doc || doc.deletedAt || !asset || !cloud || !['video', 'embed'].includes(asset.kind))
    return err(createAppError('NOT_FOUND', '未找到对应的视频资源'));
  if (!/^https?:\/\//i.test(asset.sourceUrl))
    return err(createAppError('INVALID_INPUT', '本地导入的视频无远程源链接，不支持释放原片'));
  if (!hash || asset.blobHash !== hash || (cloud.blobHash && cloud.blobHash !== hash))
    return err(createAppError('CONFLICT', '原片已变更，请刷新后再操作'));

  if (input.action === 'local') {
    if (cloud.blobHash) {
      if (store.getReferencedBlobHashesAllAccounts(docId).has(hash))
        return err(createAppError('CONFLICT', '其他文档仍在使用此缓存，已保留本机文件'));
      const key = workspaceKey('on-demand:' + hash, session);
      store.setKv(key, '1');
      const removed = await casStore.remove(hash as BlobHash);
      if (!removed.ok) {
        store.setKv(key, '0');
        return removed;
      }
    } else {
      // Files above the cloud limit exist only in the per-document local mapping.
      store.rememberLocalMedia(docId, mediaId, asset.sourceUrl, null);
      const removed = store.getReferencedBlobHashesAllAccounts().has(hash)
        ? null
        : await casStore.remove(hash as BlobHash);
      if (removed && !removed.ok) {
        if (!signal.aborted) store.rememberLocalMedia(docId, mediaId, asset.sourceUrl, hash);
        return removed;
      }
      store.setKv(releasedMediaKey(session, docId, mediaId), hash);
    }
    signal.throwIfAborted();
    const latest = store.getDocument(docId);
    if (!latest || latest.deletedAt) return err(createAppError('NOT_FOUND', '文档已删除'));
    return ok(latest);
  }

  if (cloud.blobHash !== hash) return err(createAppError('CONFLICT', '此原片未上传云端'));
  const updated = await deps.documents.update(docId, (latest) => {
    if (!latest.mediaManifest.some((m) => m.id === mediaId && m.blobHash === hash)) return null;
    return {
      mediaManifest: latest.mediaManifest.map((m) =>
        m.id === mediaId
          ? {
              ...m,
              blobHash: null,
              status: 'remote_only' as const,
              archiveState: 'metadata_only' as const,
            }
          : m,
      ),
    };
  });
  if (!updated) return err(createAppError('CONFLICT', '原片已变更，未移除'));
  await reclaimUnreferencedBlobsNow({ ...deps, hashes: [hash] });
  signal.throwIfAborted();
  return ok(updated);
}
