import {
  createAppError,
  err,
  ok,
  type AppError,
  type Result,
  type VideoNoteStyle,
} from '@clipopo/shared';
import { mutationSignal, publishDocument } from '../document-mutations.js';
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
  if (!doc || doc.deletedAt || doc.kind !== 'video_note') {
    return err(createAppError('NOT_FOUND', '文档不存在', { retryable: false }));
  }
  const asset = doc.mediaManifest[0];
  if (!asset) {
    return err(
      createAppError('INVALID_INPUT', '当前文档不包含视频或音频资源', { retryable: false }),
    );
  }

  const signal = mutationSignal(rt.deps.localStore, runOptions?.signal);
  const { onProgress, onTrace } = runOptions ?? {};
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
    !signal.aborted
  ) {
    onProgress?.('probing', '正在探测本地归档媒体...');
    const probedRes = await rt.deps.ffmpegService.probeMedia(videoFilePath, signal);
    probed = probedRes.ok ? probedRes.value : null;
  }
  const effectiveDurationSec = asset.durationSec ?? probed?.durationSec;

  if (transcript.segments.length === 0 && videoFilePath && !signal.aborted) {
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

  if (transcript.segments.length === 0 && isHttpUrl(asset.sourceUrl) && !signal.aborted) {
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
    const llmConfig = rt.deps.settingsStore.getResolvedLlmConfig(true);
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
        llmConfig,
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

    if (signal.aborted) {
      return err(createAppError('FORBIDDEN', '重新总结已取消', { retryable: true }));
    }
    const latest = rt.deps.localStore.getDocument(doc.id);
    if (!latest || latest.deletedAt || latest.localRev !== doc.localRev) {
      return err(
        createAppError('INVALID_INPUT', '原笔记已变更，已停止生成副本', { retryable: true }),
      );
    }
    if (transcript.segments.length === 0 && extraAssetHashes.length === 0) {
      return err(
        createAppError('INVALID_INPUT', transcript.diagnostic || '没有可用字幕或画面', {
          retryable: true,
        }),
      );
    }
    if (llmConfig && transcript.segments.length > 0 && !built.summaryMd?.trim()) {
      return err(
        createAppError('INTERNAL_ERROR', 'AI 总结失败，原笔记已保留', { retryable: true }),
      );
    }

    const copy = rt.deps.localStore.createDocument({
      kind: 'video_note',
      title: doc.title + '（重新生成）',
      contentMd: built.contentMd,
      tags: doc.tags,
      sourceUrl: doc.sourceUrl,
      author: doc.author,
      publishedAt: doc.publishedAt,
      clipRule: doc.clipRule,
      syncPolicy: doc.syncPolicy,
      mediaManifest: [{ ...asset, durationSec: effectiveDurationSec }],
      assetHashes: extraAssetHashes,
    });
    committed = true;
    await publishDocument(rt.deps, copy);
    return ok(copy);
  } catch (error: unknown) {
    if (signal.aborted) {
      return err(createAppError('FORBIDDEN', '重新总结已取消', { retryable: true }));
    }
    return err(
      createAppError('INTERNAL_ERROR', error instanceof Error ? error.message : '重新总结失败', {
        retryable: true,
        cause: error,
      }),
    );
  } finally {
    if (!committed) {
      await reclaimUnreferencedBlobsNow({
        localStore: rt.deps.localStore,
        casStore: rt.deps.casStore,
        logger: rt.deps.logger,
        hashes: extraAssetHashes,
      });
    }
  }
}
