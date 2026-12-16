import type { LoggerPort } from '@clipopo/core';
import { session, type Session } from 'electron';
import { isSafeExternalUrl } from './capturer-security.js';
import {
  buildImageFetchAttempts,
  CLIPOPO_REFERER_HEADER,
  rewriteClipRefererHeaders,
} from './image-fetch-policy.js';

export const CLIP_PARTITION = 'persist:webclip';
export const DEFAULT_MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export interface FetchedImageBytes {
  readonly data: Uint8Array;
  readonly mimeType: string;
}

export interface MediaFetchOptions {
  readonly allowVideo?: boolean;
  readonly maxBytes?: number;
}

export interface ImageFetcher {
  fetchImage(url: string, refererUrl?: string): Promise<FetchedImageBytes | null>;
  fetchMedia?(
    url: string,
    refererUrl?: string,
    options?: MediaFetchOptions,
  ): Promise<FetchedImageBytes | null>;
}

const guardedSessions = new WeakSet<Session>();

export function sanitizeElectronUserAgent(rawUa: string, chromeVersion?: string): string {
  const cleaned = rawUa
    .replace(/\s+Electron\/[^\s]+/gi, '')
    .replace(/\s+@?clipopo(?:\/[^\s]+)?/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned && /Chrome\/\d+/i.test(cleaned)) {
    return cleaned;
  }

  const resolvedChrome = chromeVersion?.trim() || '136.0.0.0';
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${resolvedChrome} Safari/537.36`;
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
    if (allowVideo) {
      if (pathname.endsWith('.mp4')) return 'video/mp4';
      if (pathname.endsWith('.mov')) return 'video/quicktime';
      if (pathname.endsWith('.webm')) return 'video/webm';
    }
    if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) return 'image/jpeg';
    if (pathname.endsWith('.webp')) return 'image/webp';
    if (pathname.endsWith('.gif')) return 'image/gif';
    if (pathname.endsWith('.avif')) return 'image/avif';
    return allowVideo ? null : 'image/png';
  }
  return null;
}

export function resolveDesktopChromeUserAgent(): string {
  let defaultUa: string;
  try {
    defaultUa = session.defaultSession?.getUserAgent() ?? '';
  } catch {
    defaultUa = '';
  }
  return sanitizeElectronUserAgent(defaultUa, process.versions.chrome);
}

export function ensureClipSession(logger: LoggerPort): {
  readonly session: Session;
  readonly userAgent: string;
} {
  const clipSes = session.fromPartition(CLIP_PARTITION);
  const userAgent = resolveDesktopChromeUserAgent();
  clipSes.setUserAgent(userAgent);

  if (!guardedSessions.has(clipSes)) {
    guardedSessions.add(clipSes);
    clipSes.on('will-download', (_event, item) => {
      logger.warn('blocked download in clip session', { url: item.getURL() });
      item.cancel();
    });
    clipSes.webRequest.onBeforeSendHeaders((details, callback) => {
      callback({ requestHeaders: rewriteClipRefererHeaders(details.requestHeaders) });
    });
  }

  return { session: clipSes, userAgent };
}

export async function clearClipSessionCookies(domainFilter?: string): Promise<number> {
  const clipSes = session.fromPartition(CLIP_PARTITION);
  const normalizedDomain = domainFilter?.trim().toLowerCase();
  const cookies = await clipSes.cookies.get({});
  let removed = 0;

  for (const cookie of cookies) {
    const cookieDomain = (cookie.domain ?? '').replace(/^\./, '').toLowerCase();
    if (!cookieDomain) {
      continue;
    }
    if (
      normalizedDomain &&
      cookieDomain !== normalizedDomain &&
      !cookieDomain.endsWith(`.${normalizedDomain}`)
    ) {
      continue;
    }
    const protocol = cookie.secure ? 'https:' : 'http:';
    const cookieUrl = `${protocol}//${cookieDomain}${cookie.path || '/'}`;
    await clipSes.cookies.remove(cookieUrl, cookie.name).catch(() => undefined);
    removed++;
  }
  return removed;
}

export function createClipImageFetcher(logger: LoggerPort): ImageFetcher {
  const fetchMedia = async (
    mediaUrl: string,
    refererUrl?: string,
    options?: MediaFetchOptions,
  ): Promise<FetchedImageBytes | null> => {
    if (!isSafeExternalUrl(mediaUrl)) {
      logger.warn('blocked unsafe media url', { mediaUrl });
      return null;
    }
    const allowVideo = options?.allowVideo === true;
    const maxBytes = options?.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;
    const { session: clipSes } = ensureClipSession(logger);

    for (const attempt of buildImageFetchAttempts(refererUrl)) {
      try {
        const resp = await clipSes.fetch(mediaUrl, {
          credentials: attempt.credentials,
          headers: {
            [CLIPOPO_REFERER_HEADER]: attempt.referer,
          },
          signal: AbortSignal.timeout(allowVideo ? 30_000 : 20_000),
        });
        if (!resp.ok) {
          continue;
        }
        const mimeType = inferMediaMimeType(resp.headers.get('content-type'), mediaUrl, allowVideo);
        if (!mimeType) {
          continue;
        }
        const data = new Uint8Array(await resp.arrayBuffer());
        if (data.byteLength === 0 || data.byteLength > maxBytes) {
          continue;
        }
        return { data, mimeType };
      } catch {
        // Retry with next referer/credentials attempt on next iteration
      }
    }
    return null;
  };

  return {
    fetchImage: (imageUrl, refererUrl) => fetchMedia(imageUrl, refererUrl, { allowVideo: false }),
    fetchMedia,
  };
}
