import { randomUUID } from 'node:crypto';
import {
  buildDiagnosticFingerprint,
  createAppError,
  err,
  extractSafeDomain,
  formatBlobUri,
  ok,
  rewriteImageUrls,
  sanitizeDiagnosticUrl,
  type AppError,
  type ClipTraceRecord,
  type ClipTraceStep,
  type MediaArchiveFailureItem,
  type MediaAsset,
  type Result,
} from '@clipopo/shared';
import type { ClipProgressEvent } from '../../shared/ipc.js';
import type { LocalDocument } from '../db/types.js';
import { toByteStream } from '../storage/cas-blob-store.js';
import { isSafeExternalUrl } from './capturer-security.js';
import type { MediaFetchFailureDetail } from './clip-session.js';
import type { LocalStore } from '../db/local-store.js';
import type { ClipTraceRecorder } from '../diagnostics/trace-recorder.js';
import type { DocumentWriter } from '../document-mutations.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { ImageFetcher } from './electron-capturer.js';

export interface MediaRepairDeps {
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly documents: DocumentWriter;
  readonly imageFetcher: ImageFetcher;
  readonly traceRecorder?: ClipTraceRecorder;
  readonly onTraceRecorded?: (record: ClipTraceRecord) => void;
}

function needsMediaRepair(item: MediaAsset): boolean {
  if (item.kind === 'image') {
    return (item.status === 'failed' || !item.blobHash) && isSafeExternalUrl(item.sourceUrl);
  }
  if (item.kind === 'live_photo') {
    const missingPhoto =
      (item.status === 'failed' || !item.blobHash) && isSafeExternalUrl(item.sourceUrl);
    const missingMotion = Boolean(
      item.motionUrl && !item.motionBlobHash && isSafeExternalUrl(item.motionUrl),
    );
    return missingPhoto || missingMotion;
  }
  return false;
}

async function fetchRepairToCas(
  deps: MediaRepairDeps,
  url: string,
  refererUrl: string | undefined,
  allowVideo: boolean,
  onFailure: (detail: MediaFetchFailureDetail) => void,
): Promise<string | null> {
  let fetchFailure: MediaFetchFailureDetail | undefined;
  const captureFailure = (detail: MediaFetchFailureDetail): void => {
    fetchFailure = detail;
  };
  const fetched = allowVideo
    ? await deps.imageFetcher.fetchMedia?.(url, refererUrl, {
        allowVideo: true,
        onFailure: captureFailure,
      })
    : await deps.imageFetcher.fetchImage(url, refererUrl, { onFailure: captureFailure });
  if (!fetched) {
    onFailure(fetchFailure ?? { reason: 'network_error', attempts: 1 });
    return null;
  }
  if (allowVideo && !fetched.mimeType.startsWith('video/')) {
    onFailure({ reason: 'invalid_mime', attempts: 1 });
    return null;
  }
  const ingested = await deps.casStore.ingest({
    kind: 'byte_stream',
    mimeType: fetched.mimeType,
    stream: toByteStream(fetched.data),
  });
  if (!ingested.ok) {
    onFailure({ reason: 'cas_error', attempts: 1 });
    return null;
  }
  return ingested.value.hash;
}

async function recordMediaRepairTrace(
  deps: MediaRepairDeps,
  params: {
    readonly doc: LocalDocument;
    readonly taskId?: string;
    readonly startedAt: string;
    readonly startedAtMs: number;
    readonly mediaManifest: readonly MediaAsset[];
    readonly mediaFailures: readonly MediaArchiveFailureItem[];
    readonly step: ClipTraceStep;
    readonly failedError?: string;
  },
): Promise<void> {
  if (!deps.traceRecorder) return;
  const rawUrl = params.doc.sourceUrl ?? 'https://local.clipopo.invalid/';
  const safeUrl = sanitizeDiagnosticUrl(rawUrl);
  const domain = extractSafeDomain(rawUrl);
  let local = 0;
  let failed = 0;
  let remoteOnly = 0;
  for (const item of params.mediaManifest) {
    if (item.status === 'failed' || item.archiveState === 'failed') failed += 1;
    else if (item.status === 'local') local += 1;
    else if (item.status === 'remote_only') remoteOnly += 1;
  }
  const outcome = params.failedError
    ? 'failed'
    : params.mediaFailures.length > 0 || failed > 0
      ? 'degraded'
      : 'ok';
  const errorCode =
    outcome === 'ok' ? null : params.failedError ? 'MEDIA_REPAIR_FAILED' : 'MEDIA_ARCHIVE_FAILED';
  const record: ClipTraceRecord = {
    traceId: randomUUID(),
    taskId: params.taskId ?? null,
    documentId: params.doc.id,
    taskKind: 'article_clip',
    outcome,
    syncPolicyEffective: params.doc.syncSeq === undefined ? 'local_only' : 'cloud_sync',
    domain,
    inputUrl: safeUrl,
    finalUrl: safeUrl,
    startedAt: params.startedAt,
    finishedAt: new Date().toISOString(),
    totalDurationMs: Math.max(0, Date.now() - params.startedAtMs),
    failedStage: outcome === 'ok' ? null : 'archiving',
    errorCode,
    errorMessage:
      params.failedError ??
      (outcome === 'degraded'
        ? `${String(Math.max(failed, params.mediaFailures.length))} 项媒体资源归档失败`
        : null),
    degradedReasons: outcome === 'degraded' ? ['MEDIA_ARCHIVE_FAILED'] : [],
    clipRule: params.doc.clipRule,
    cleanSource: null,
    wordCount: params.doc.wordCount,
    mediaSummary: { total: params.mediaManifest.length, local, failed, remoteOnly },
    mediaFailures: [...params.mediaFailures].slice(0, 30),
    steps: [params.step],
    hasHtmlSnapshot: false,
    hasScreenshot: false,
    fingerprint: buildDiagnosticFingerprint({
      taskKind: 'article_clip',
      domain,
      failedStage: outcome === 'ok' ? null : 'archiving',
      errorCode,
      clipRule: params.doc.clipRule,
    }),
  };
  const saved = await deps.traceRecorder.record({ record });
  if (saved) deps.onTraceRecorded?.(saved.record);
}

export async function runArticleMediaRepair(
  deps: MediaRepairDeps,
  params: {
    readonly doc: LocalDocument;
    readonly taskId?: string;
    readonly signal: AbortSignal;
    readonly onProgress?: (event: ClipProgressEvent) => void;
  },
): Promise<Result<LocalDocument, AppError>> {
  const { doc, taskId, signal, onProgress } = params;
  const targets = doc.mediaManifest.filter(needsMediaRepair);
  if (targets.length === 0) {
    return err(
      createAppError('INVALID_INPUT', '当前文档没有需要补抓的缺失图片', { retryable: false }),
    );
  }

  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  onProgress?.({
    stage: 'archiving',
    message: `正在补抓 ${String(targets.length)} 项未归档图片...`,
  });

  const refererUrl = doc.sourceUrl && isSafeExternalUrl(doc.sourceUrl) ? doc.sourceUrl : undefined;
  const patchedById = new Map<string, Pick<MediaAsset, 'blobHash' | 'motionBlobHash'>>();
  const originals = new Map(targets.map((item) => [item.id, item]));
  const mediaFailures: MediaArchiveFailureItem[] = [];
  let recoveredCount = 0;
  let stillFailedCount = 0;

  const pushFailure = (url: string, kind: string, detail: MediaFetchFailureDetail): void => {
    if (mediaFailures.length >= 30) return;
    mediaFailures.push({
      url: sanitizeDiagnosticUrl(url),
      kind,
      reason: detail.reason,
      ...(detail.httpStatus !== undefined ? { httpStatus: detail.httpStatus } : {}),
      attempts: detail.attempts,
    });
  };

  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < targets.length && !signal.aborted) {
      const item = targets[cursor++];
      if (!item) continue;
      if (item.kind === 'image') {
        const hash = await fetchRepairToCas(deps, item.sourceUrl, refererUrl, false, (d) =>
          pushFailure(item.sourceUrl, 'image', d),
        );
        if (hash) {
          recoveredCount += 1;
          patchedById.set(item.id, { blobHash: hash });
        } else {
          stillFailedCount += 1;
        }
        continue;
      }

      if (item.kind === 'live_photo') {
        let photoHash = item.blobHash ?? null;
        let motionHash = item.motionBlobHash ?? null;
        let itemRecovered = false;
        if (!photoHash && isSafeExternalUrl(item.sourceUrl)) {
          photoHash = await fetchRepairToCas(deps, item.sourceUrl, refererUrl, false, (d) =>
            pushFailure(item.sourceUrl, 'live_photo', d),
          );
          if (photoHash) itemRecovered = true;
        }
        if (item.motionUrl && !motionHash && isSafeExternalUrl(item.motionUrl) && !signal.aborted) {
          const motionUrl = item.motionUrl;
          motionHash = await fetchRepairToCas(deps, motionUrl, refererUrl, true, (d) =>
            pushFailure(motionUrl, 'live_photo_motion', d),
          );
          if (motionHash) itemRecovered = true;
        }
        if (itemRecovered) {
          recoveredCount += 1;
          patchedById.set(item.id, { blobHash: photoHash, motionBlobHash: motionHash });
        }
        if (!photoHash || !motionHash) stillFailedCount += 1;
      }
    }
  }

  const workersCount = Math.min(4, Math.max(1, targets.length));
  await Promise.all(Array.from({ length: workersCount }, () => worker()));

  if (signal.aborted) {
    return err(createAppError('FORBIDDEN', '补抓图片已取消', { retryable: true }));
  }

  const step: ClipTraceStep = {
    stage: 'archiving',
    step: 'media_repair',
    status: stillFailedCount > 0 ? (recoveredCount > 0 ? 'warn' : 'error') : 'ok',
    startedAt,
    durationMs: Math.max(0, Date.now() - startedAtMs),
    detail: `targets=${String(targets.length)}, recovered=${String(recoveredCount)}, failed=${String(stillFailedCount)}`,
  };

  if (recoveredCount === 0) {
    const errorMsg = `仍有 ${String(stillFailedCount)} 项图片无法获取，建议先在内置浏览器打开来源页登录或检查网络后再试`;
    await recordMediaRepairTrace(deps, {
      doc,
      taskId,
      startedAt,
      startedAtMs,
      mediaManifest: doc.mediaManifest,
      mediaFailures,
      step,
      failedError: errorMsg,
    });
    return err(createAppError('INTERNAL_ERROR', errorMsg, { retryable: true }));
  }

  const updated = await deps.documents.update(doc.id, (latest) => {
    const replacements = new Map<string, string>();
    const nextManifest = latest.mediaManifest.map((m): MediaAsset => {
      const patch = patchedById.get(m.id);
      const original = originals.get(m.id);
      if (
        !patch ||
        original?.sourceUrl !== m.sourceUrl ||
        original.kind !== m.kind ||
        original.motionUrl !== m.motionUrl ||
        !needsMediaRepair(m)
      )
        return m;
      if (m.kind === 'image' && patch.blobHash) {
        replacements.set(m.sourceUrl, formatBlobUri(patch.blobHash));
        return { ...m, blobHash: patch.blobHash, status: 'local' };
      }
      const blobHash = m.blobHash ?? patch.blobHash;
      const motionBlobHash = m.motionBlobHash ?? patch.motionBlobHash;
      return {
        ...m,
        blobHash,
        posterBlobHash: blobHash,
        motionBlobHash,
        status: blobHash ? 'local' : 'failed',
        archiveState: blobHash && motionBlobHash ? 'archived' : 'failed',
      };
    });
    const contentMd = rewriteImageUrls(latest.contentMd, replacements);
    return {
      ...(contentMd !== latest.contentMd ? { contentMd } : {}),
      mediaManifest: nextManifest,
    };
  });

  if (!updated) {
    return err(createAppError('NOT_FOUND', '原文档已删除', { retryable: false }));
  }

  await recordMediaRepairTrace(deps, {
    doc: updated,
    taskId,
    startedAt,
    startedAtMs,
    mediaManifest: updated.mediaManifest,
    mediaFailures,
    step,
  });
  return ok(updated);
}
