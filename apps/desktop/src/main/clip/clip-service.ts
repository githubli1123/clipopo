import { clipDocument, getDefaultRules, rewriteImageUrls } from '@clipopo/clip-engine';
import type { LoggerPort } from '@clipopo/core';
import {
  createAppError,
  err,
  ok,
  resolveEffectiveSyncPolicy,
  type AppError,
  type CleanRequest,
  type CleanResult,
  type CleanUsedImage,
  type Result,
  type SyncPolicy,
} from '@clipopo/shared';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import { toByteStream, type CasBlobStore } from '../storage/cas-blob-store.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
import type { ImageFetcher, PageCapturer } from './electron-capturer.js';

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
}

async function downloadUsedImages(
  usedImages: readonly CleanUsedImage[],
  imageFetcher: ImageFetcher,
  casStore: CasBlobStore,
  refererUrl?: string,
): Promise<{ readonly replacements: Map<string, string>; readonly assetHashes: string[] }> {
  const replacements = new Map<string, string>();
  const assetHashes = new Set<string>();
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < usedImages.length) {
      const idx = cursor++;
      const img = usedImages[idx];
      if (!img) {
        continue;
      }
      const fetched = await imageFetcher.fetchImage(img.url, refererUrl);
      if (!fetched) {
        continue;
      }
      const ingested = await casStore.ingest({
        kind: 'byte_stream',
        mimeType: fetched.mimeType,
        stream: toByteStream(fetched.data),
      });
      if (!ingested.ok) {
        continue;
      }
      replacements.set(img.url, `blob://${ingested.value.hash}`);
      assetHashes.add(ingested.value.hash);
    }
  }

  const workersCount = Math.min(4, Math.max(1, usedImages.length));
  await Promise.all(Array.from({ length: workersCount }, () => worker()));

  return { replacements, assetHashes: [...assetHashes] };
}

export class ClipService {
  private busy = false;

  constructor(private readonly deps: ClipServiceDeps) {}

  async clipUrl(input: ClipUrlInput): Promise<Result<LocalDocument, AppError>> {
    if (this.busy) {
      return err(
        createAppError('CONFLICT', 'Another clip task is in progress', { retryable: true }),
      );
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(input.url);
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
    try {
      const requestedPolicy: SyncPolicy = input.syncPolicy ?? 'inherit';
      const effective = resolveEffectiveSyncPolicy(
        requestedPolicy,
        this.deps.localStore.getDefaultSyncPolicy(),
      );

      const captured = await this.deps.capturer.capture(parsedUrl.href);
      const cleanReq: CleanRequest = {
        url: captured.finalUrl,
        html: captured.html,
        capturedAt: new Date().toISOString(),
      };

      const cleanResult = await this.cleanWithPolicy(cleanReq, effective);
      if (cleanResult.status !== 'ok') {
        return err(createAppError('INVALID_INPUT', cleanResult.message, { retryable: false }));
      }

      const { replacements, assetHashes } = await downloadUsedImages(
        cleanResult.usedImages,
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
        syncPolicy: requestedPolicy,
      });

      await this.deps.mdMirror.syncDocument(doc);
      if (effective === 'cloud_sync') {
        this.deps.onDocumentChanged?.();
      }
      return ok(doc);
    } catch (error: unknown) {
      return err(
        createAppError(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : 'Article clip failed',
          { retryable: false, cause: error },
        ),
      );
    } finally {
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

    const cached = this.deps.localStore.getCachedRulesList();
    const rules = cached.length > 0 ? cached : getDefaultRules();
    return await clipDocument(cleanReq, rules);
  }
}
