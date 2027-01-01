import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import {
  createAppError,
  err,
  ok,
  type AppError,
  type MediaAsset,
  type Result,
} from '@clipopo/shared';
import { mutationSignal } from '../document-mutations.js';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { DocumentWriter } from '../document-mutations.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import { guessMimeFromPath } from '../storage/mime.js';
import type { FfmpegService } from './ffmpeg-service.js';

export interface AttachLocalMediaInput {
  readonly docId: string;
  readonly mediaId: string;
  readonly filePath: string;
}

export interface AttachLocalMediaDeps {
  readonly localStore: LocalStore;
  readonly casStore: Pick<CasBlobStore, 'ingest'>;
  readonly documents: DocumentWriter;
  readonly ffmpegService: Pick<FfmpegService, 'probeMedia'> &
    Partial<Pick<FfmpegService, 'extractCoverFrame'>>;
  readonly logger: LoggerPort;
  readonly tempDir: string;
}

/**
 * 精简 L4 本地媒体挂载：仅流式入 CAS + 补探测时长/封面并更新 mediaManifest，
 * 不自动触发 AI 总结或 Agent（方便记笔记挂载视频与后续扩展）。
 */
export async function attachLocalMediaToDocument(
  deps: AttachLocalMediaDeps,
  input: AttachLocalMediaInput,
): Promise<Result<LocalDocument, AppError>> {
  const signal = mutationSignal(deps.localStore);
  const doc = deps.localStore.getDocument(input.docId);
  if (!doc) {
    return err(createAppError('NOT_FOUND', '文档不存在', { retryable: false }));
  }
  const targetIdx = doc.mediaManifest.findIndex((m) => m.id === input.mediaId);
  const existingAsset = targetIdx >= 0 ? doc.mediaManifest[targetIdx] : undefined;
  if (!existingAsset) {
    return err(createAppError('NOT_FOUND', '未找到对应的视频或音频资源', { retryable: false }));
  }

  let fileSize: number;
  try {
    const info = await stat(input.filePath);
    if (!info.isFile() || info.size <= 0) {
      return err(createAppError('INVALID_INPUT', '所选文件为空或无效', { retryable: false }));
    }
    fileSize = info.size;
  } catch (error: unknown) {
    return err(
      createAppError('NOT_FOUND', '无法读取所选媒体文件', { retryable: false, cause: error }),
    );
  }

  const mimeType = guessMimeFromPath(input.filePath);
  const isVideo = mimeType.startsWith('video/');
  const isAudio = mimeType.startsWith('audio/');
  if (!isVideo && !isAudio) {
    return err(createAppError('INVALID_INPUT', '请选择有效的视频或音频文件', { retryable: false }));
  }

  const ingestRes = await deps.casStore.ingest({
    kind: 'file_path',
    path: input.filePath,
    mimeType,
  });
  if (!ingestRes.ok) {
    return ingestRes;
  }
  const blobHash = ingestRes.value.hash;
  const probeRes = await deps.ffmpegService.probeMedia(input.filePath);
  const probed = probeRes.ok ? probeRes.value : null;

  let posterBlobHash = existingAsset.posterBlobHash ?? null;
  if (
    !posterBlobHash &&
    isVideo &&
    (probed === null || probed.hasVideo) &&
    deps.ffmpegService.extractCoverFrame
  ) {
    const coverPath = join(deps.tempDir, `attach-${input.docId}-${input.mediaId}-cover.jpg`);
    try {
      await mkdir(deps.tempDir, { recursive: true });
      const seekSec =
        probed?.durationSec !== undefined ? Math.min(2, Math.floor(probed.durationSec / 4)) : 1;
      const coverRes = await deps.ffmpegService.extractCoverFrame(
        input.filePath,
        coverPath,
        seekSec,
      );
      if (coverRes.ok) {
        const coverIngest = await deps.casStore.ingest({
          kind: 'file_path',
          path: coverPath,
          mimeType: 'image/jpeg',
        });
        if (coverIngest.ok) {
          posterBlobHash = coverIngest.value.hash;
        }
      }
    } finally {
      await rm(coverPath, { force: true }).catch(() => undefined);
    }
  }

  if (signal.aborted) return err(createAppError('FORBIDDEN', '账号已切换', { retryable: false }));
  const updated = await deps.documents.update(doc.id, (latest) => {
    const latestIdx = latest.mediaManifest.findIndex((m) => m.id === input.mediaId);
    const latestAsset = latestIdx >= 0 ? latest.mediaManifest[latestIdx] : undefined;
    if (
      !latestAsset ||
      latestAsset.sourceUrl !== existingAsset.sourceUrl ||
      latestAsset.blobHash !== existingAsset.blobHash
    ) {
      return null;
    }
    const mergedAsset: MediaAsset = {
      ...latestAsset,
      kind: isAudio ? 'audio' : 'video',
      mimeType,
      ...(probed?.durationSec !== undefined ? { durationSec: probed.durationSec } : {}),
      ...(probed?.width !== undefined ? { width: probed.width } : {}),
      ...(probed?.height !== undefined ? { height: probed.height } : {}),
      role: 'content',
      archiveState: 'archived',
      blobHash,
      posterBlobHash: posterBlobHash ?? latestAsset.posterBlobHash ?? null,
      status: 'local',
    };
    const nextManifest = latest.mediaManifest.map((m, i) => (i === latestIdx ? mergedAsset : m));
    return { mediaManifest: nextManifest };
  });
  if (!updated) {
    return err(
      createAppError('CONFLICT', '文档或原片已变化，请刷新后重新关联', { retryable: false }),
    );
  }
  deps.logger.info('attached local media to document', {
    docId: doc.id,
    mediaId: input.mediaId,
    byteSize: fileSize,
    mimeType,
  });
  return ok(updated);
}
