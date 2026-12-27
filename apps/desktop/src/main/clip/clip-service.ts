import { clipDocument, rewriteImageUrls } from '@clipopo/clip-engine';
import type { LoggerPort } from '@clipopo/core';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import {
  AppException,
  createAppError,
  err,
  extractHttpUrlFromInput,
  isAppError,
  ok,
  resolveEffectiveSyncPolicy,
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
import { buildArticleClipTraceRecord } from '../diagnostics/article-trace-builder.js';
import type { ClipTraceRecorder } from '../diagnostics/trace-recorder.js';
import type { FailureSceneSnapshot } from '../diagnostics/trace-types.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
import { isSafeExternalUrl } from './capturer-security.js';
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
    if (this.busy) {
      return err(
        createAppError('CONFLICT', 'Another clip task is in progress', { retryable: true }),
      );
    }
    const emitProgress = runOptions?.onProgress ?? this.deps.onProgress;

    const extractedUrl = extractHttpUrlFromInput(input.url);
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

    const persistTrace = async (opts: {
      readonly documentId?: string;
      readonly mediaManifest?: readonly MediaAsset[];
      readonly outputMarkdown?: string;
      readonly canceled?: boolean;
      readonly error?: { readonly code: string; readonly message: string };
    }): Promise<void> => {
      if (!this.deps.traceRecorder) return;
      const record = buildArticleClipTraceRecord({
        taskId: runOptions?.taskId,
        documentId: opts.documentId,
        inputUrl: parsedUrl.href,
        finalUrl: captured?.finalUrl ?? failureScene?.finalUrl ?? parsedUrl.href,
        syncPolicyEffective: effective,
        startedAt,
        startedAtMs,
        canceled: Boolean(opts.canceled),
        cleanSource,
        cleanResult,
        mediaManifest: opts.mediaManifest,
        mediaFailures,
        steps,
        failedStage: currentStage,
        error: opts.error,
      });
      const saved = await this.deps.traceRecorder.record({
        record,
        rawHtml: captured?.html ?? failureScene?.html,
        screenshotJpeg: captured?.screenshotJpeg ?? failureScene?.screenshotJpeg,
        outputMarkdown: opts.outputMarkdown,
      });
      if (saved && !signal.aborted) {
        this.deps.onTraceRecorded?.(saved.record);
      }
    };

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

      currentStage = 'archiving';
      emitProgress?.({
        stage: 'archiving',
        message: '正在清洗正文并归档离线媒体...',
      });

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
      const cleaned = await this.cleanWithPolicy(cleanReq, effective);
      signal.throwIfAborted();
      cleanSource = cleaned.source;
      cleanResult = cleaned.result;
      steps.push({
        stage: 'extracting',
        step: 'clean_engine',
        status: cleanResult.status === 'ok' ? 'ok' : 'error',
        startedAt: new Date(cleanStart).toISOString(),
        durationMs: Math.max(0, Date.now() - cleanStart),
        detail:
          cleanResult.status === 'ok'
            ? `source=${cleanSource}, rule=${cleanResult.rule}, words=${String(cleanResult.wordCount)}`
            : `source=${cleanSource}, status=${cleanResult.status}, msg=${cleanResult.message}`,
      });
      if (cleanResult.status !== 'ok') {
        await this.deps.debugDumper?.dump({
          inputUrl: parsedUrl.href,
          capturedAt,
          finalUrl: captured.finalUrl,
          captureProfile: captured.captureProfile,
          html: captured.html,
          screenshotPng: captured.screenshotPng,
          metaHints: captured.metaHints,
          mediaHints: captured.mediaHints,
          cleanSource,
          cleanResult,
          error: { code: 'INVALID_INPUT', message: cleanResult.message },
        });
        await persistTrace({});
        return err(createAppError('INVALID_INPUT', cleanResult.message, { retryable: false }));
      }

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
      const doc = this.deps.localStore.createDocument({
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

      await publishDocument(this.deps, doc);
      signal.throwIfAborted();
      const embeddedVideoIds = doc.mediaManifest
        .filter(
          (m) =>
            (m.kind === 'video' || m.kind === 'embed') &&
            m.role !== 'decorative' &&
            isSafeExternalUrl(m.sourceUrl),
        )
        .map((m) => m.id);
      if (embeddedVideoIds.length > 0) {
        this.deps.onEmbeddedVideosDiscovered?.(doc, embeddedVideoIds);
      }
      await this.deps.debugDumper?.dump({
        inputUrl: parsedUrl.href,
        capturedAt,
        finalUrl: captured.finalUrl,
        captureProfile: captured.captureProfile,
        html: captured.html,
        screenshotPng: captured.screenshotPng,
        metaHints: captured.metaHints,
        mediaHints: captured.mediaHints,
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
        await this.deps.debugDumper?.dump({
          inputUrl: parsedUrl.href,
          capturedAt: capturedAt || new Date().toISOString(),
          finalUrl: captured.finalUrl,
          captureProfile: captured.captureProfile,
          html: captured.html,
          screenshotPng: captured.screenshotPng,
          metaHints: captured.metaHints,
          mediaHints: captured.mediaHints,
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

  private async cleanWithPolicy(
    cleanReq: CleanRequest,
    effectivePolicy: 'local_only' | 'cloud_sync',
  ): Promise<{ readonly result: CleanResult; readonly source: 'cloud' | 'local' }> {
    const session = this.deps.localStore.getAuthSession();
    if (effectivePolicy === 'cloud_sync' && session) {
      const cloudRes = await this.deps.cloudClient.clean(session, cleanReq);
      if (cloudRes.ok) {
        return { result: cloudRes.value, source: 'cloud' };
      }
      this.deps.logger.warn('cloud clean unavailable, falling back to local clip-engine', {
        code: cloudRes.error.code,
        message: cloudRes.error.message,
      });
    }

    const cached = this.deps.localStore.getCachedSiteSpecsList();
    const specs = cached.length > 0 ? cached : getDefaultSiteSpecs();
    return { result: await clipDocument(cleanReq, specs), source: 'local' };
  }
}
