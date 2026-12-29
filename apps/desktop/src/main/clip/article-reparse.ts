import { clipDocument } from '@clipopo/clip-engine';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import {
  createAppError,
  err,
  extractHttpUrlFromInput,
  ok,
  type AppError,
  type CleanRequest,
  type CleanResult,
  type ClipTraceStep,
  type EffectiveSyncPolicy,
  type MediaArchiveFailureItem,
  type MediaAsset,
  type Result,
  type SyncPolicy,
} from '@clipopo/shared';
import type { ArticleReparseMode, ReparseTargetMode } from '../../shared/ipc.js';
import type { LocalDocument } from '../db/types.js';
import { buildArticleClipTraceRecord } from '../diagnostics/article-trace-builder.js';
import type { FailureSceneSnapshot } from '../diagnostics/trace-types.js';
import { reclaimUnreferencedBlobsNow } from '../storage/blob-gc.js';
import { isSafeExternalUrl } from './capturer-security.js';
import type { ClipServiceDeps } from './clip-service.js';
import type { CapturedPage } from './electron-capturer.js';

export interface ReparseArticleDocInput {
  readonly docId: string;
  readonly mode: ArticleReparseMode;
  readonly targetMode: ReparseTargetMode;
}

export interface ArticleReparseTarget {
  readonly doc: LocalDocument;
  readonly targetMode: ReparseTargetMode;
}

type OkCleanResult = Extract<CleanResult, { status: 'ok' }>;

export function parseClipHttpUrl(rawUrl: string): Result<URL, AppError> {
  const extractedUrl = extractHttpUrlFromInput(rawUrl);
  if (!extractedUrl) {
    return err(
      createAppError('INVALID_INPUT', '未识别到有效的 http/https 网页链接', { retryable: false }),
    );
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(extractedUrl);
  } catch {
    return err(createAppError('INVALID_INPUT', 'Invalid URL', { retryable: false }));
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return err(
      createAppError('INVALID_INPUT', 'Only http and https URLs are supported', {
        retryable: false,
      }),
    );
  }
  return ok(parsedUrl);
}

export async function persistArticleCaptureTrace(
  deps: ClipServiceDeps,
  params: {
    readonly taskId?: string;
    readonly documentId?: string;
    readonly inputUrl: string;
    readonly captured: CapturedPage | null;
    readonly failureScene: FailureSceneSnapshot | null;
    readonly syncPolicyEffective: EffectiveSyncPolicy;
    readonly startedAt: string;
    readonly startedAtMs: number;
    readonly canceled?: boolean;
    readonly cleanSource?: 'cloud' | 'local';
    readonly cleanResult?: CleanResult;
    readonly mediaManifest?: readonly MediaAsset[];
    readonly mediaFailures: readonly MediaArchiveFailureItem[];
    readonly steps: readonly ClipTraceStep[];
    readonly failedStage: string;
    readonly outputMarkdown?: string;
    readonly signal: AbortSignal;
    readonly error?: { readonly code: string; readonly message: string };
  },
): Promise<void> {
  if (!deps.traceRecorder) return;
  const record = buildArticleClipTraceRecord({
    taskId: params.taskId,
    documentId: params.documentId,
    inputUrl: params.inputUrl,
    finalUrl: params.captured?.finalUrl ?? params.failureScene?.finalUrl ?? params.inputUrl,
    syncPolicyEffective: params.syncPolicyEffective,
    startedAt: params.startedAt,
    startedAtMs: params.startedAtMs,
    canceled: Boolean(params.canceled),
    cleanSource: params.cleanSource,
    cleanResult: params.cleanResult,
    mediaManifest: params.mediaManifest,
    mediaFailures: params.mediaFailures,
    steps: params.steps,
    failedStage: params.failedStage,
    error: params.error,
  });
  const saved = await deps.traceRecorder.record({
    record,
    rawHtml: params.captured?.html ?? params.failureScene?.html,
    screenshotJpeg: params.captured?.screenshotJpeg ?? params.failureScene?.screenshotJpeg,
    outputMarkdown: params.outputMarkdown,
  });
  if (saved && !params.signal.aborted) {
    deps.onTraceRecorded?.(saved.record);
  }
}

export async function cleanArticleWithPolicy(
  deps: ClipServiceDeps,
  cleanReq: CleanRequest,
  effectivePolicy: EffectiveSyncPolicy,
): Promise<{ readonly result: CleanResult; readonly source: 'cloud' | 'local' }> {
  const session = deps.localStore.getAuthSession();
  if (effectivePolicy === 'cloud_sync' && session) {
    const cloudRes = await deps.cloudClient.clean(session, cleanReq);
    if (cloudRes.ok) {
      return { result: cloudRes.value, source: 'cloud' };
    }
    deps.logger.warn('cloud clean unavailable, falling back to local clip-engine', {
      code: cloudRes.error.code,
      message: cloudRes.error.message,
    });
  }

  const cached = deps.localStore.getCachedSiteSpecsList();
  const specs = cached.length > 0 ? cached : getDefaultSiteSpecs();
  return { result: await clipDocument(cleanReq, specs), source: 'local' };
}

export async function dumpArticleCaptureDebug(
  deps: ClipServiceDeps,
  params: {
    readonly inputUrl: string;
    readonly capturedAt: string;
    readonly captured: CapturedPage;
    readonly cleanSource?: 'cloud' | 'local';
    readonly cleanResult?: CleanResult;
    readonly mediaManifest?: readonly MediaAsset[];
    readonly outputMarkdown?: string;
    readonly documentId?: string;
    readonly error?: { readonly code: string; readonly message: string };
  },
): Promise<void> {
  await deps.debugDumper?.dump({
    inputUrl: params.inputUrl,
    capturedAt: params.capturedAt,
    finalUrl: params.captured.finalUrl,
    captureProfile: params.captured.captureProfile,
    html: params.captured.html,
    screenshotPng: params.captured.screenshotPng,
    metaHints: params.captured.metaHints,
    mediaHints: params.captured.mediaHints,
    cleanSource: params.cleanSource,
    cleanResult: params.cleanResult,
    mediaManifest: params.mediaManifest,
    outputMarkdown: params.outputMarkdown,
    documentId: params.documentId,
    error: params.error,
  });
}

export function notifyDiscoveredEmbeddedVideos(deps: ClipServiceDeps, doc: LocalDocument): void {
  const embeddedVideoIds = doc.mediaManifest
    .filter(
      (m) =>
        (m.kind === 'video' || m.kind === 'embed') &&
        m.role !== 'decorative' &&
        m.archiveState !== 'failed' &&
        isSafeExternalUrl(m.sourceUrl),
    )
    .map((m) => m.id);
  if (embeddedVideoIds.length > 0) {
    deps.onEmbeddedVideosDiscovered?.(doc, embeddedVideoIds);
  }
}

export async function commitArticleCaptureResult(
  deps: ClipServiceDeps,
  params: {
    readonly parsedUrl: URL;
    readonly captured: CapturedPage;
    readonly cleanResult: OkCleanResult;
    readonly contentMd: string;
    readonly assetHashes: readonly string[];
    readonly mediaManifest: readonly MediaAsset[];
    readonly requestedPolicy: SyncPolicy;
    readonly reparseTarget?: ArticleReparseTarget;
  },
): Promise<Result<LocalDocument, AppError>> {
  const {
    parsedUrl,
    captured,
    cleanResult,
    contentMd,
    assetHashes,
    mediaManifest,
    requestedPolicy,
    reparseTarget,
  } = params;

  if (!reparseTarget) {
    const created = deps.localStore.createDocument({
      kind: 'article_clip',
      title: cleanResult.doc.title || parsedUrl.hostname,
      contentMd,
      tags: [],
      sourceUrl: captured.finalUrl,
      author: cleanResult.doc.author ?? null,
      publishedAt: cleanResult.doc.published ?? null,
      clipRule: cleanResult.rule,
      wordCount: cleanResult.wordCount,
      assetHashes,
      mediaManifest,
      syncPolicy: requestedPolicy,
    });
    return ok(created);
  }

  const { doc, targetMode } = reparseTarget;
  if (targetMode === 'copy') {
    const latest = deps.localStore.getDocument(doc.id);
    const baseTitle = cleanResult.doc.title || latest?.title || doc.title || parsedUrl.hostname;
    const copy = deps.localStore.createDocument({
      kind: 'article_clip',
      title: `${baseTitle}（重新解析）`,
      contentMd,
      tags: [...(latest?.tags ?? doc.tags)],
      sourceUrl: captured.finalUrl,
      author: cleanResult.doc.author ?? null,
      publishedAt: cleanResult.doc.published ?? null,
      clipRule: cleanResult.rule,
      wordCount: cleanResult.wordCount,
      assetHashes,
      mediaManifest,
      syncPolicy: latest?.syncPolicy ?? doc.syncPolicy,
    });
    return ok(copy);
  }

  let conflictError: AppError | null = null;
  const previousAssetHashes = [...doc.assetHashes];
  const updated = deps.localStore.updateDocumentAtomic(doc.id, (latest) => {
    if (latest.contentMd !== doc.contentMd) {
      conflictError = createAppError(
        'CONFLICT',
        '重新解析期间正文已被手动编辑，为保护修改已停止覆盖；可选择另存为新副本',
        { retryable: true },
      );
      return null;
    }
    return {
      title: cleanResult.doc.title || latest.title,
      contentMd,
      sourceUrl: captured.finalUrl,
      author: cleanResult.doc.author ?? null,
      publishedAt: cleanResult.doc.published ?? null,
      clipRule: cleanResult.rule,
      wordCount: cleanResult.wordCount,
      assetHashes,
      mediaManifest,
    };
  });

  if (conflictError || !updated) {
    await reclaimUnreferencedBlobsNow({
      localStore: deps.localStore,
      casStore: deps.casStore,
      logger: deps.logger,
      hashes: assetHashes,
    });
    return err(conflictError ?? createAppError('NOT_FOUND', '原文档已删除', { retryable: false }));
  }

  if (previousAssetHashes.length > 0) {
    await reclaimUnreferencedBlobsNow({
      localStore: deps.localStore,
      casStore: deps.casStore,
      logger: deps.logger,
      hashes: previousAssetHashes,
    });
  }
  return ok(updated);
}
