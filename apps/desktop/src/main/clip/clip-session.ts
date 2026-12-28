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

export const CLIP_PARTITION = 'persist:webclip';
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

export function createClipImageFetcher(logger: LoggerPort): ImageFetcher {
  const fetchMedia = async (
    mediaUrl: string,
    refererUrl?: string,
    options?: MediaFetchOptions,
  ): Promise<FetchedImageBytes | null> => {
    if (!isSafeExternalUrl(mediaUrl)) {
      logger.warn('blocked unsafe media url', { mediaUrl });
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
      tried += 1;
      try {
        const resp = await clipSes.fetch(mediaUrl, {
          credentials: attempt.credentials,
          headers: {
            [CLIPOPO_REFERER_HEADER]: attempt.referer,
          },
          signal: AbortSignal.timeout(allowVideo ? 30_000 : 20_000),
        });
        if (!resp.ok) {
          lastReason = 'http_error';
          lastHttpStatus = resp.status;
          continue;
        }
        const mimeType = inferMediaMimeType(resp.headers.get('content-type'), mediaUrl, allowVideo);
        if (!mimeType) {
          lastReason = 'invalid_mime';
          lastHttpStatus = resp.status;
          continue;
        }
        const data = new Uint8Array(await resp.arrayBuffer());
        if (data.byteLength === 0 || data.byteLength > maxBytes) {
          lastReason = 'empty_or_too_large';
          lastHttpStatus = resp.status;
          continue;
        }
        return { data, mimeType };
      } catch (error: unknown) {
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
  };

  return {
    fetchImage: (imageUrl, refererUrl, opts) =>
      fetchMedia(imageUrl, refererUrl, { allowVideo: false, onFailure: opts?.onFailure }),
    fetchMedia,
  };
}
