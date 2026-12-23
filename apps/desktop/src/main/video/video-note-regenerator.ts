import {
  createAppError,
  err,
  ok,
  resolveEffectiveSyncPolicy,
  type AppError,
  type Result,
  type VideoNoteStyle,
} from '@clipopo/shared';
import type { LocalDocument } from '../db/types.js';
import { reclaimUnreferencedBlobsNow } from '../storage/blob-gc.js';
import type { ProbedMediaInfo } from './ffmpeg-service.js';
import { extractLocalVideoTranscript } from './local-subtitle-extractor.js';
import {
  buildSourceKey,
  isHttpUrl,
  type RemoteVideoRunOptions,
  type RemoteVideoRuntime,
} from './remote-video-embedded.js';
import { buildVideoNoteContent, type ResolvedTranscript } from './video-transcript-resolver.js';

export interface RegenerateVideoNoteInput {
  readonly taskId: string;
  readonly docId: string;
  readonly noteStyle?: VideoNoteStyle;
}

export async function runRegenerateVideoNote(
  rt: RemoteVideoRuntime,
  input: RegenerateVideoNoteInput,
  runOptions?: RemoteVideoRunOptions,
): Promise<Result<LocalDocument, AppError>> {
  const doc = rt.deps.localStore.getDocument(input.docId);
  if (!doc) {
    return err(createAppError('NOT_FOUND', '文档不存在', { retryable: false }));
  }
  const asset = doc.mediaManifest[0];
  if (!asset) {
    return err(
      createAppError('INVALID_INPUT', '当前文档不包含视频或音频资源', { retryable: false }),
    );
  }

  const { signal, onProgress, onTrace } = runOptions ?? {};
  const settings = rt.deps.settingsStore.getSettings();
  const noteStyle: VideoNoteStyle = input.noteStyle ?? settings.noteStyle;
  const videoFilePath = asset.blobHash
    ? await rt.deps.casStore.getExistingBlobFilePath(asset.blobHash)
    : null;

  const candidateKeys: string[] = [];
  if (asset.blobHash) {
    candidateKeys.push(`media:${asset.blobHash}`);
  }
  if (isHttpUrl(asset.sourceUrl)) {
    candidateKeys.push(buildSourceKey(asset.sourceUrl, asset.provider ?? 'generic'));
  }

  let transcript: ResolvedTranscript = { source: 'none', language: null, segments: [] };
  for (const key of candidateKeys) {
    const cached = rt.deps.transcriptCache.get(key);
    if (cached && cached.segments.length > 0) {
      transcript = {
        source: cached.sourceType,
        language: cached.language,
        segments: cached.segments,
      };
      break;
    }
  }

  let probed: ProbedMediaInfo | null = null;
  if (
    videoFilePath &&
    (transcript.segments.length === 0 || !asset.durationSec) &&
    !signal?.aborted
  ) {
    onProgress?.('probing', '正在探测本地归档媒体...');
    const probedRes = await rt.deps.ffmpegService.probeMedia(videoFilePath, signal);
    probed = probedRes.ok ? probedRes.value : null;
  }
  const effectiveDurationSec = asset.durationSec ?? probed?.durationSec;

  if (transcript.segments.length === 0 && videoFilePath && !signal?.aborted) {
    transcript = await extractLocalVideoTranscript(
      {
        taskId: input.taskId,
        filePath: videoFilePath,
        cacheKey: asset.blobHash ? `media:${asset.blobHash}` : `doc:${doc.id}`,
        probed,
        asrConfig: rt.deps.settingsStore.getResolvedAsrConfig(true),
        allowSidecar: false,
        signal,
        onProgress,
      },
      {
        ffmpegService: rt.deps.ffmpegService,
        transcriptCache: rt.deps.transcriptCache,
        createAsr: rt.createAsr,
        logger: rt.deps.logger,
        tempDir: rt.tempDir,
      },
    );
  }

  if (transcript.segments.length === 0 && isHttpUrl(asset.sourceUrl) && !signal?.aborted) {
    const ytDlpOpts = await rt.buildYtDlpOpts(asset.sourceUrl, undefined, signal);
    const remoteTranscript = await rt.resolveTranscriptForUrl({
      taskId: input.taskId,
      url: asset.sourceUrl,
      platform: asset.provider ?? 'generic',
      allowAsr: true,
      ytDlpOpts,
      signal,
      onProgress,
    });
    if (remoteTranscript.segments.length > 0) {
      transcript = remoteTranscript;
    } else {
      const mergedDiagnostic = [
        ...new Set(
          [transcript.diagnostic, remoteTranscript.diagnostic]
            .map((d) => d?.trim())
            .filter((d): d is string => Boolean(d)),
        ),
      ].join('；');
      transcript = {
        ...transcript,
        ...(mergedDiagnostic ? { diagnostic: mergedDiagnostic } : {}),
      };
    }
  }

  let extraAssetHashes: string[] = [];
  let committed = false;
  try {
    const built = await buildVideoNoteContent(
      {
        taskId: input.taskId,
        title: doc.title,
        mediaId: asset.id,
        durationSec: effectiveDurationSec,
        sourceUrl: doc.sourceUrl,
        transcript,
        noteStyle,
        videoFilePath,
        llmConfig: rt.deps.settingsStore.getResolvedLlmConfig(true),
        signal,
        onProgress,
        onTrace,
      },
      {
        casStore: rt.deps.casStore,
        ffmpegService: rt.deps.ffmpegService,
        createLlm: rt.createLlm,
        logger: rt.deps.logger,
        tempDir: rt.tempDir,
      },
    );
    extraAssetHashes = built.extraAssetHashes;

    if (signal?.aborted) {
      await reclaimUnreferencedBlobsNow({
        localStore: rt.deps.localStore,
        casStore: rt.deps.casStore,
        logger: rt.deps.logger,
        hashes: extraAssetHashes,
      });
      return err(createAppError('FORBIDDEN', '重新总结已取消', { retryable: true }));
    }

    const updated = rt.deps.localStore.updateDocumentAtomic(doc.id, (latest) => {
      const idx = latest.mediaManifest.findIndex((m) => m.id === asset.id);
      const nextManifest =
        idx >= 0 &&
        effectiveDurationSec !== undefined &&
        latest.mediaManifest[idx]?.durationSec === undefined
          ? latest.mediaManifest.map((m, i) =>
              i === idx ? { ...m, durationSec: effectiveDurationSec } : m,
            )
          : undefined;
      return {
        contentMd: built.contentMd,
        ...(nextManifest ? { mediaManifest: nextManifest } : {}),
      };
    });
    if (!updated) {
      await reclaimUnreferencedBlobsNow({
        localStore: rt.deps.localStore,
        casStore: rt.deps.casStore,
        logger: rt.deps.logger,
        hashes: extraAssetHashes,
      });
      return err(createAppError('NOT_FOUND', '文档已删除', { retryable: false }));
    }
    committed = true;
    await rt.deps.mdMirror.syncDocument(updated);
    const effective = resolveEffectiveSyncPolicy(
      updated.syncPolicy,
      rt.deps.localStore.getDefaultSyncPolicy(),
    );
    if (effective === 'cloud_sync') {
      rt.deps.onDocumentChanged?.();
    }
    return ok(updated);
  } catch (error: unknown) {
    if (!committed) {
      await reclaimUnreferencedBlobsNow({
        localStore: rt.deps.localStore,
        casStore: rt.deps.casStore,
        logger: rt.deps.logger,
        hashes: extraAssetHashes,
      });
    }
    if (signal?.aborted) {
      return err(createAppError('FORBIDDEN', '重新总结已取消', { retryable: true }));
    }
    return err(
      createAppError('INTERNAL_ERROR', error instanceof Error ? error.message : '重新总结失败', {
        retryable: true,
        cause: error,
      }),
    );
  }
}
