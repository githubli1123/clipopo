import { createHash } from 'node:crypto';
import type { LoggerPort } from '@clipopo/core';
import {
  MAX_CLOUD_BLOB_BYTES,
  type MediaArchiveFailureReason,
  type SiteSpec,
} from '@clipopo/shared';
import { session, type Session, type WebContents } from 'electron';
import {
  formatNativeClipUserAgent,
  initClipUserAgentFallback,
  resolveClipUaMode,
  resolveClipUserAgent,
} from './clip-ua.js';
import { guessMimeFromPath } from '../storage/mime.js';
import { isSafeExternalUrl } from './capturer-security.js';
import {
  ensureClipBeforeRequestHook,
  registerClipBeforeRequestObserver,
  registerClipNetworkLifecycleObserver,
  registerClipResponseHeaderObserver,
  type BeforeRequestObserver,
  type ClipNetworkLifecycleObserver,
  type ClipNetworkRequestEndEvent,
  type ClipNetworkRequestStartEvent,
  type ClipNetworkResponseHeadersEvent,
  type ResponseHeaderObserver,
} from './clip-web-request.js';
import {
  buildImageFetchAttempts,
  CLIPOPO_REFERER_HEADER,
  rewriteClipRefererHeaders,
} from './image-fetch-policy.js';

export {
  registerClipBeforeRequestObserver,
  registerClipNetworkLifecycleObserver,
  registerClipResponseHeaderObserver,
  type BeforeRequestObserver,
  type ClipNetworkLifecycleObserver,
  type ClipNetworkRequestEndEvent,
  type ClipNetworkRequestStartEvent,
  type ClipNetworkResponseHeadersEvent,
  type ResponseHeaderObserver,
};

export let CLIP_PARTITION = 'webclip-signed-out';

export function selectClipWorkspace(account: { serverUrl: string; user: { id: string } } | null) {
  CLIP_PARTITION = account
    ? 'persist:webclip-' +
      createHash('sha256')
        .update(JSON.stringify([account.serverUrl, account.user.id]))
        .digest('hex')
    : 'webclip-signed-out';
}
export const DEFAULT_MAX_IMAGE_BYTES = MAX_CLOUD_BLOB_BYTES;

export interface FetchedImageBytes {
  readonly data: Uint8Array;
  readonly mimeType: string;
}

export interface MediaFetchFailureDetail {
  readonly reason: MediaArchiveFailureReason;
  readonly httpStatus?: number;
  readonly attempts: number;
}

export interface MediaFetchOptions {
  readonly allowVideo?: boolean;
  readonly maxBytes?: number;
  readonly onFailure?: (failure: MediaFetchFailureDetail) => void;
}

export interface ImageFetcher {
  fetchImage(
    url: string,
    refererUrl?: string,
    options?: Pick<MediaFetchOptions, 'onFailure'>,
  ): Promise<FetchedImageBytes | null>;
  fetchMedia?(
    url: string,
    refererUrl?: string,
    options?: MediaFetchOptions,
  ): Promise<FetchedImageBytes | null>;
}

const guardedSessions = new WeakSet<Session>();

type ClipDownloadVerdict = 'cancel' | 'default';
type ClipDownloadPolicy = (contents: WebContents) => ClipDownloadVerdict;
const downloadPolicies: ClipDownloadPolicy[] = [];

/**
 * 注册会话级下载策略：返回 'default' 放行给 Electron 默认保存对话框，
 * 返回/不返回则走默认取消（保护隐藏采集窗口不被下载弹窗打断）。
 * 典型用途：内置浏览器标签页允许下载（参考 ekko-studio 下载语义）。
 */
export function registerClipDownloadPolicy(policy: ClipDownloadPolicy): () => void {
  downloadPolicies.push(policy);
  return () => {
    const index = downloadPolicies.indexOf(policy);
    if (index >= 0) {
      downloadPolicies.splice(index, 1);
    }
  };
}

/**
 * 保留兼容导出：清洗默认 UA 时仅剥离 Clipopo app token，保留 Electron 原始标识。
 */
export function normalizeClipUserAgent(rawUa: string): string {
  return formatNativeClipUserAgent(rawUa);
}

/**
 * 供 Node 侧外部请求（媒体回放下载、字幕抓取等非会话请求）使用的 UA：
 * 按目标 URL 匹配同一套站点档位（chrome / native），保证与浏览器窗口同源。
 */
export function resolveClipClientUserAgent(url?: string, siteSpecs?: readonly SiteSpec[]): string {
  return resolveClipUserAgent(url ? resolveClipUaMode(url, siteSpecs) : 'chrome');
}

export function inferMediaMimeType(
  contentTypeHeader: string | null,
  mediaUrl: string,
  allowVideo: boolean,
): string | null {
  const baseMime = contentTypeHeader?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (baseMime.startsWith('image/')) {
    return baseMime;
  }
  if (allowVideo && baseMime.startsWith('video/')) {
    return baseMime;
  }
  if (!baseMime || baseMime === 'application/octet-stream' || baseMime.startsWith('binary/')) {
    let pathname: string;
    try {
      pathname = new URL(mediaUrl).pathname.toLowerCase();
    } catch {
      pathname = mediaUrl.toLowerCase();
    }
    const guessed = guessMimeFromPath(pathname);
    if (allowVideo && guessed.startsWith('video/')) {
      return guessed;
    }
    if (guessed.startsWith('image/')) {
      return guessed;
    }
    return allowVideo ? null : 'image/png';
  }
  return null;
}

export function ensureClipSession(logger: LoggerPort): {
  readonly session: Session;
} {
  initClipUserAgentFallback();
  const clipSes = session.fromPartition(CLIP_PARTITION);

  if (!guardedSessions.has(clipSes)) {
    guardedSessions.add(clipSes);
    clipSes.on('will-download', (_event, item, contents) => {
      for (const policy of downloadPolicies) {
        if (policy(contents) === 'default') {
          return;
        }
      }
      logger.warn('blocked download in clip session', { url: item.getURL() });
      item.cancel();
    });
    clipSes.webRequest.onBeforeSendHeaders((details, callback) => {
      callback({ requestHeaders: rewriteClipRefererHeaders(details.requestHeaders) });
    });
    clipSes.setPermissionRequestHandler((_wc, permission, callback) => {
      logger.debug('denied clip session permission request', { permission });
      callback(false);
    });
    clipSes.setPermissionCheckHandler(() => false);
    ensureClipBeforeRequestHook(clipSes, logger);
  }

  return { session: clipSes };
}

export interface ClipAssetStream {
  mimeType: string;
  stream: AsyncIterable<Uint8Array>;
}

export async function* boundedMediaBody(
  resp: Response,
  maxBytes: number,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  if (!resp.body) throw new RangeError('媒体为空');
  const reader = resp.body.getReader();
  let bytes = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      const value: unknown = part.value;
      if (!(value instanceof Uint8Array)) throw new TypeError('媒体流不是有效的字节数据');
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new RangeError('媒体过大');
      yield value;
    }
    if (!bytes) throw new RangeError('媒体为空');
  } finally {
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
}

export async function fetchClipStream(
  logger: LoggerPort,
  mediaUrl: string,
  refererUrl?: string,
  options?: MediaFetchOptions & { signal?: AbortSignal; kind?: 'image' | 'audio' | 'video' },
): Promise<ClipAssetStream | null> {
  if (!isSafeExternalUrl(mediaUrl)) {
    logger.warn('blocked unsafe media url');
    options?.onFailure?.({ reason: 'unsafe_url', attempts: 0 });
    return null;
  }
  const allowVideo = options?.allowVideo === true;
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const { session: clipSes } = ensureClipSession(logger);
  const attempts = buildImageFetchAttempts(refererUrl);
  let lastReason: MediaArchiveFailureReason = 'network_error';
  let lastHttpStatus: number | undefined;
  let tried = 0;
  for (const attempt of attempts) {
    options?.signal?.throwIfAborted();
    tried += 1;
    try {
      const timeout = AbortSignal.timeout(allowVideo ? 120_000 : 20_000);
      const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      const resp = await clipSes.fetch(mediaUrl, {
        credentials: attempt.credentials,
        headers: { [CLIPOPO_REFERER_HEADER]: attempt.referer },
        signal,
      });
      lastHttpStatus = resp.status;
      if (!resp.ok) {
        await resp.body?.cancel();
        lastReason = 'http_error';
        continue;
      }
      const contentType = resp.headers.get('content-type');
      const mimeType =
        options?.kind === 'audio'
          ? contentType?.split(';')[0]?.trim().toLowerCase()
          : inferMediaMimeType(contentType, mediaUrl, allowVideo);
      if (!mimeType || (options?.kind && !mimeType.startsWith(options.kind + '/'))) {
        await resp.body?.cancel();
        lastReason = 'invalid_mime';
        continue;
      }
      if (Number(resp.headers.get('content-length')) > maxBytes) {
        await resp.body?.cancel();
        lastReason = 'empty_or_too_large';
        break;
      }
      return { mimeType, stream: boundedMediaBody(resp, maxBytes, signal) };
    } catch (error: unknown) {
      options?.signal?.throwIfAborted();
      const name = error instanceof Error ? error.name : '';
      lastReason = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network_error';
    }
  }
  options?.onFailure?.({
    reason: lastReason,
    ...(lastHttpStatus !== undefined ? { httpStatus: lastHttpStatus } : {}),
    attempts: tried,
  });
  return null;
}

export function createClipImageFetcher(logger: LoggerPort): ImageFetcher {
  const fetchMedia = async (
    url: string,
    referer?: string,
    options?: MediaFetchOptions,
  ): Promise<FetchedImageBytes | null> => {
    const asset = await fetchClipStream(logger, url, referer, options);
    if (!asset) return null;
    try {
      const chunks: Uint8Array[] = [];
      for await (const part of asset.stream) chunks.push(part);
      return { data: Buffer.concat(chunks), mimeType: asset.mimeType };
    } catch (error) {
      options?.onFailure?.({
        reason: error instanceof RangeError ? 'empty_or_too_large' : 'network_error',
        attempts: 1,
      });
      return null;
    }
  };
  return {
    fetchImage: (imageUrl, refererUrl, opts) =>
      fetchMedia(imageUrl, refererUrl, { allowVideo: false, onFailure: opts?.onFailure }),
    fetchMedia,
  };
}
