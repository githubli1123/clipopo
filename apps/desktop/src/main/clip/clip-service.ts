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
  type Result,
  type SyncPolicy,
} from '@clipopo/shared';
import type { ClipProgressEvent } from '../../shared/ipc.js';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
import type { ImageFetcher, PageCapturer } from './electron-capturer.js';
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
  readonly onDocumentChanged?: () => void;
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
    runOptions?: { readonly onProgress?: (event: ClipProgressEvent) => void },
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
    try {
      const requestedPolicy: SyncPolicy = input.syncPolicy ?? 'inherit';
      const effective = resolveEffectiveSyncPolicy(
        requestedPolicy,
        this.deps.localStore.getDefaultSyncPolicy(),
      );

      const captured = await this.deps.capturer.capture(parsedUrl.href, {
        signal: abortController.signal,
        onProgress: emitProgress,
      });
      if (abortController.signal.aborted) {
        return err(createAppError('FORBIDDEN', '剪藏已取消', { retryable: true }));
      }

      emitProgress?.({
        stage: 'archiving',
        message: '正在清洗正文并归档离线媒体...',
      });

      const cleanReq: CleanRequest = {
        url: captured.finalUrl,
        html: captured.html,
        capturedAt: new Date().toISOString(),
        ...(captured.captureProfile ? { captureProfile: captured.captureProfile } : {}),
        ...(captured.metaHints ? { metaHints: captured.metaHints } : {}),
        ...(captured.mediaHints ? { mediaHints: [...captured.mediaHints] } : {}),
      };

      const cleanResult = await this.cleanWithPolicy(cleanReq, effective);
      if (cleanResult.status !== 'ok') {
        return err(createAppError('INVALID_INPUT', cleanResult.message, { retryable: false }));
      }

      const { replacements, assetHashes, mediaManifest } = await archiveMediaAssets(
        cleanResult,
        this.deps.imageFetcher,
        this.deps.casStore,
        captured.finalUrl,
      );

      const contentMd = rewriteImageUrls(cleanResult.markdown, replacements);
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

      await this.deps.mdMirror.syncDocument(doc);
      if (effective === 'cloud_sync') {
        this.deps.onDocumentChanged?.();
      }
      return ok(doc);
    } catch (error: unknown) {
      if (error instanceof AppException || isAppError(error)) {
        return err(
          createAppError(error.code, error.message, {
            retryable: error.retryable,
            cause: error,
          }),
        );
      }
      return err(
        createAppError(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : 'Article clip failed',
          { retryable: false, cause: error },
        ),
      );
    } finally {
      this.activeAbortController = null;
      this.busy = false;
    }
  }

  private async cleanWithPolicy(
    cleanReq: CleanRequest,
    effectivePolicy: 'local_only' | 'cloud_sync',
  ): Promise<CleanResult> {
    const session = this.deps.localStore.getAuthSession();
    if (effectivePolicy === 'cloud_sync' && session) {
      const cloudRes = await this.deps.cloudClient.clean(session, cleanReq);
      if (cloudRes.ok) {
        return cloudRes.value;
      }
      this.deps.logger.warn('cloud clean unavailable, falling back to local clip-engine', {
        code: cloudRes.error.code,
        message: cloudRes.error.message,
      });
    }

    const cached = this.deps.localStore.getCachedSiteSpecsList();
    const specs = cached.length > 0 ? cached : getDefaultSiteSpecs();
    return await clipDocument(cleanReq, specs);
  }
}
