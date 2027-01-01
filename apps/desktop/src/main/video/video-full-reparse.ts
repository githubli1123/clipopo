import { createAppError, err, type AppError, type Result } from '@clipopo/shared';
import { isServerVideoNote } from '../../shared/clip-urls.js';
import { isSafeExternalUrl } from '../clip/capturer-security.js';
import { mutationSignal } from '../document-mutations.js';
import type { LocalDocument } from '../db/types.js';
import { runClipVideoUrl } from './remote-video-clipper.js';
import {
  buildSourceKey,
  type RemoteVideoRunOptions,
  type RemoteVideoRuntime,
} from './remote-video-embedded.js';
import { runRegenerateVideoNote, type RegenerateVideoNoteInput } from './video-note-regenerator.js';

export async function runFullReparseVideoNote(
  rt: RemoteVideoRuntime,
  input: RegenerateVideoNoteInput,
  runOptions?: RemoteVideoRunOptions,
): Promise<Result<LocalDocument, AppError>> {
  const doc = rt.deps.localStore.getDocument(input.docId);
  if (!doc || doc.deletedAt || doc.kind !== 'video_note') {
    return err(createAppError('NOT_FOUND', '文档不存在', { retryable: false }));
  }
  if (isServerVideoNote(doc)) {
    return err(
      createAppError('INVALID_INPUT', '请从视频笔记重新提交完整采集任务。', { retryable: false }),
    );
  }

  const asset = doc.mediaManifest[0];
  const remoteUrl = [doc.sourceUrl, asset?.sourceUrl].find((u): u is string =>
    Boolean(u && isSafeExternalUrl(u)),
  );
  const targetMode = input.targetMode ?? 'copy';

  if (remoteUrl) {
    if (asset?.blobHash) {
      rt.deps.transcriptCache.remove?.(`media:${asset.blobHash}`);
    }
    rt.deps.transcriptCache.remove?.(buildSourceKey(remoteUrl, asset?.provider ?? 'generic'));
    return runClipVideoUrl(
      rt,
      {
        taskId: input.taskId,
        url: remoteUrl,
        bypassTranscriptCache: true,
        commitTarget: {
          docId: doc.id,
          baselineContentMd: doc.contentMd,
          baselineTitle: doc.title,
          baselineMediaHash: asset?.blobHash,
          targetMode,
        },
      },
      runOptions,
    );
  }

  const signal = mutationSignal(rt.deps.localStore, runOptions?.signal);
  const localPath = asset?.blobHash
    ? await rt.deps.casStore.getExistingBlobFilePath(asset.blobHash)
    : null;
  if (signal.aborted) {
    return err(createAppError('FORBIDDEN', '重新解析已取消', { retryable: true }));
  }
  if (!asset?.blobHash || !localPath) {
    return err(
      createAppError(
        'INVALID_INPUT',
        '未找到本地归档视频且无来源链接，请先关联本地视频文件后再重新解析',
        { retryable: false },
      ),
    );
  }

  rt.deps.transcriptCache.remove?.(`media:${asset.blobHash}`);
  rt.deps.transcriptCache.remove?.(`doc:${doc.id}`);
  return runRegenerateVideoNote(
    rt,
    {
      ...input,
      reparseMode: 'subtitles_only',
      targetMode,
    },
    runOptions,
  );
}
