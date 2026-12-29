import type { LoggerPort } from '@clipopo/core';
import {
  AppException,
  createAppError,
  err,
  isAppError,
  ok,
  resolveEffectiveSyncPolicy,
  rewriteImageUrls,
  type AppError,
  type CleanRequest,
  type CleanResult,
  type ClipTraceRecord,
  type ClipTraceStep,
  type MediaArchiveFailureItem,
  type MediaAsset,
  type Result,
  type SyncPolicy,
} from '@clipopo/shared';
import { mutationSignal, publishDocument } from '../document-mutations.js';
import type { ClipProgressEvent } from '../../shared/ipc.js';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { ClipTraceRecorder } from '../diagnostics/trace-recorder.js';
import type { FailureSceneSnapshot } from '../diagnostics/trace-types.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
import { runArticleMediaRepair } from './article-media-repair.js';
import {
  cleanArticleWithPolicy,
  commitArticleCaptureResult,
  dumpArticleCaptureDebug,
  notifyDiscoveredEmbeddedVideos,
  parseClipHttpUrl,
  persistArticleCaptureTrace,
  type ArticleReparseTarget,
  type ReparseArticleDocInput,
} from './article-reparse.js';
import type { ClipDebugDumper } from './clip-debug-dumper.js';
import type { CapturedPage, ImageFetcher, PageCapturer } from './electron-capturer.js';
import { archiveMediaAssets } from './media-archiver.js';

export interface ClipUrlInput {
  readonly url: string;
  readonly syncPolicy?: SyncPolicy;
}

export interface ClipServiceDeps {
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly mdMirror: MdMirrorService;
  readonly cloudClient: CloudApiClient;
  readonly capturer: PageCapturer;
  readonly imageFetcher: ImageFetcher;
  readonly logger: LoggerPort;
  readonly debugDumper?: ClipDebugDumper;
  readonly traceRecorder?: ClipTraceRecorder;
  readonly onTraceRecorded?: (record: ClipTraceRecord) => void;
  readonly onDocumentChanged?: () => void;
  readonly onEmbeddedVideosDiscovered?: (doc: LocalDocument, mediaIds: readonly string[]) => void;
  readonly onProgress?: (event: ClipProgressEvent) => void;
}

export class ClipService {
  private busy = false;
  private activeAbortController: AbortController | null = null;

  constructor(private readonly deps: ClipServiceDeps) {}

  cancelActiveClip(): boolean {
    if (!this.busy || !this.activeAbortController) {
      return false;
    }
    this.activeAbortController.abort();
    return true;
  }

  async clipUrl(
    input: ClipUrlInput,
    runOptions?: {
      readonly taskId?: string;
      readonly onProgress?: (event: ClipProgressEvent) => void;
    },
  ): Promise<Result<LocalDocument, AppError>> {
    return this.runCapturePipeline({ url: input.url, syncPolicy: input.syncPolicy }, runOptions);
  }

  async reparseDocument(
    input: ReparseArticleDocInput,
    runOptions?: {
      readonly taskId?: string;
      readonly onProgress?: (event: ClipProgressEvent) => void;
    },
  ): Promise<Result<LocalDocument, AppError>> {
    if (this.busy) {
      return err(
        createAppError('CONFLICT', 'Another clip task is in progress', { retryable: true }),
      );
    }
    const doc = this.deps.localStore.getDocument(input.docId);
    if (!doc || doc.deletedAt || doc.kind !== 'article_clip') {
      return err(createAppError('NOT_FOUND', '网页剪藏文档不存在', { retryable: false }));
    }
    if (input.mode === 'repair_media') {
      this.busy = true;
      const abortController = new AbortController();
      this.activeAbortController = abortController;
      const signal = mutationSignal(this.deps.localStore, abortController.signal);
      try {
        return await runArticleMediaRepair(this.deps, {
          doc,
          taskId: runOptions?.taskId,
          signal,
          onProgress: runOptions?.onProgress ?? this.deps.onProgress,
        });
      } finally {
        this.activeAbortController = null;
        this.busy = false;
      }
    }
    if (!doc.sourceUrl) {
      return err(
        createAppError('INVALID_INPUT', '当前文档缺少来源网址，无法重新采集', { retryable: false }),
      );
    }
    return this.runCapturePipeline(
      {
        url: doc.sourceUrl,
        syncPolicy: doc.syncPolicy,
        reparseTarget: { doc, targetMode: input.targetMode },
      },
      runOptions,
    );
  }

  private async runCapturePipeline(
    input: ClipUrlInput & { readonly reparseTarget?: ArticleReparseTarget },
    runOptions?: {
      readonly taskId?: string;
      readonly onProgress?: (event: ClipProgressEvent) => void;
    },
  ): Promise<Result<LocalDocument, AppError>> {
    if (this.busy) {
      return err(
        createAppError('CONFLICT', 'Another clip task is in progress', { retryable: true }),
      );
    }
    const emitProgress = runOptions?.onProgress ?? this.deps.onProgress;

    const parsedRes = parseClipHttpUrl(input.url);
    if (!parsedRes.ok) {
      return parsedRes;
    }
    const parsedUrl = parsedRes.value;

    this.busy = true;
    const abortController = new AbortController();
    this.activeAbortController = abortController;
    const signal = mutationSignal(this.deps.localStore, abortController.signal);
    const startedAtMs = Date.now();
    const startedAt = new Date(startedAtMs).toISOString();
    const steps: ClipTraceStep[] = [];
    const mediaFailures: MediaArchiveFailureItem[] = [];
    let currentStage = 'loading';
    let failureScene: FailureSceneSnapshot | null = null;
    let captured: CapturedPage | null = null;
    let capturedAt = '';
    let cleanSource: 'cloud' | 'local' | undefined;
    let cleanResult: CleanResult | undefined;
    const requestedPolicy: SyncPolicy = input.syncPolicy ?? 'inherit';
    const effective = resolveEffectiveSyncPolicy(
      requestedPolicy,
      this.deps.localStore.getDefaultSyncPolicy(),
    );

    const persistTrace = (opts: {
      readonly documentId?: string;
      readonly mediaManifest?: readonly MediaAsset[];
      readonly outputMarkdown?: string;
      readonly canceled?: boolean;
      readonly error?: { readonly code: string; readonly message: string };
    }): Promise<void> =>
      persistArticleCaptureTrace(this.deps, {
        taskId: runOptions?.taskId,
        inputUrl: parsedUrl.href,
        captured,
        failureScene,
        syncPolicyEffective: effective,
        startedAt,
        startedAtMs,
        cleanSource,
        cleanResult,
        mediaFailures,
        steps,
        failedStage: currentStage,
        signal,
        ...opts,
      });

    try {
      captured = await this.deps.capturer.capture(parsedUrl.href, {
        signal,
        onProgress: (ev) => {
          currentStage = ev.stage;
          emitProgress?.(ev);
        },
        captureScreenshot: Boolean(this.deps.debugDumper || this.deps.traceRecorder),
        onStep: (step) => {
          steps.push(step);
        },
        onFailureScene: (scene) => {
          failureScene = scene;
        },
      });
      signal.throwIfAborted();

      currentStage = 'extracting';
      emitProgress?.({ stage: 'extracting', message: '正在清洗与提取正文结构...' });

      capturedAt = new Date().toISOString();
      const cleanReq: CleanRequest = {
        url: captured.finalUrl,
        html: captured.html,
        capturedAt,
        ...(captured.captureProfile ? { captureProfile: captured.captureProfile } : {}),
        ...(captured.metaHints ? { metaHints: captured.metaHints } : {}),
        ...(captured.mediaHints ? { mediaHints: [...captured.mediaHints] } : {}),
      };

      const cleanStart = Date.now();
      const cleaned = await cleanArticleWithPolicy(this.deps, cleanReq, effective);
      signal.throwIfAborted();
      cleanSource = cleaned.source;
      cleanResult = cleaned.result;
      steps.push({
        stage: 'extracting',
        step: 'clean_engine',
        status:
          cleanResult.status !== 'ok'
            ? 'error'
            : cleanResult.diagnostics?.mediaReconciliation?.missing.length
              ? 'warn'
              : 'ok',
        startedAt: new Date(cleanStart).toISOString(),
        durationMs: Math.max(0, Date.now() - cleanStart),
        detail:
          cleanResult.status === 'ok'
            ? `source=${cleanSource}, rule=${cleanResult.rule}, words=${String(cleanResult.wordCount)}`
            : `source=${cleanSource}, status=${cleanResult.status}, msg=${cleanResult.message}`,
      });
      if (cleanResult.status !== 'ok') {
        await dumpArticleCaptureDebug(this.deps, {
          inputUrl: parsedUrl.href,
          capturedAt,
          captured,
          cleanSource,
          cleanResult,
          error: { code: 'INVALID_INPUT', message: cleanResult.message },
        });
        await persistTrace({});
        return err(createAppError('INVALID_INPUT', cleanResult.message, { retryable: false }));
      }

      currentStage = 'archiving';
      emitProgress?.({ stage: 'archiving', message: '正在归档离线图片与媒体资源...' });

      const archiveStart = Date.now();
      const { replacements, assetHashes, mediaManifest } = await archiveMediaAssets(
        cleanResult,
        this.deps.imageFetcher,
        this.deps.casStore,
        captured.finalUrl,
        this.deps.traceRecorder
          ? (failure) => {
              if (mediaFailures.length < 30) {
                mediaFailures.push(failure);
              }
            }
          : undefined,
      );
      steps.push({
        stage: 'archiving',
        step: 'media_archive',
        status: mediaFailures.length > 0 ? 'warn' : 'ok',
        startedAt: new Date(archiveStart).toISOString(),
        durationMs: Math.max(0, Date.now() - archiveStart),
        detail: `total=${String(mediaManifest.length)}, failed=${String(mediaFailures.length)}`,
      });

      const contentMd = rewriteImageUrls(cleanResult.markdown, replacements);
      signal.throwIfAborted();
      const committedRes = await commitArticleCaptureResult(this.deps, {
        parsedUrl,
        captured,
        cleanResult,
        contentMd,
        assetHashes,
        mediaManifest,
        requestedPolicy,
        reparseTarget: input.reparseTarget,
      });
      if (!committedRes.ok) {
        await persistTrace({
          documentId: input.reparseTarget?.doc.id,
          mediaManifest,
          error: { code: committedRes.error.code, message: committedRes.error.message },
        });
        return committedRes;
      }
      const doc = committedRes.value;

      await publishDocument(this.deps, doc);
      signal.throwIfAborted();
      notifyDiscoveredEmbeddedVideos(this.deps, doc);
      await dumpArticleCaptureDebug(this.deps, {
        inputUrl: parsedUrl.href,
        capturedAt,
        captured,
        cleanSource,
        cleanResult,
        mediaManifest,
        outputMarkdown: contentMd,
        documentId: doc.id,
      });
      await persistTrace({
        documentId: doc.id,
        mediaManifest,
        outputMarkdown: contentMd,
      });
      return ok(doc);
    } catch (error: unknown) {
      if (signal.aborted) {
        await persistTrace({ canceled: true });
        return err(createAppError('FORBIDDEN', '剪藏已取消', { retryable: true }));
      }
      const appErr =
        error instanceof AppException || isAppError(error)
          ? createAppError(error.code, error.message, {
              retryable: error.retryable,
              cause: error,
            })
          : createAppError(
              'INTERNAL_ERROR',
              error instanceof Error ? error.message : 'Article clip failed',
              { retryable: false, cause: error },
            );
      if (captured) {
        await dumpArticleCaptureDebug(this.deps, {
          inputUrl: parsedUrl.href,
          capturedAt: capturedAt || new Date().toISOString(),
          captured,
          cleanSource,
          cleanResult,
          error: { code: appErr.code, message: appErr.message },
        });
      }
      await persistTrace({
        error: { code: appErr.code, message: appErr.message },
      });
      return err(appErr);
    } finally {
      this.activeAbortController = null;
      this.busy = false;
    }
  }
}
