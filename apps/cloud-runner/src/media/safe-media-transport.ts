import { MAX_CLOUD_BLOB_BYTES } from '@clipopo/shared';
import type { APIRequestContext } from 'playwright-core';
import type { RunnerNetworkGuard } from '../security/network-guard.js';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

const EXT_MIME_MAP: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
};

export type FetchMediaOutcome =
  | { readonly kind: 'ok'; readonly bytes: Uint8Array; readonly mimeType: string }
  | { readonly kind: 'oversized' }
  | { readonly kind: 'failed'; readonly reason: string };

export function inferMediaMimeType(
  contentTypeHeader: string | null | undefined,
  mediaUrl: string,
  allowVideo: boolean,
): string | null {
  const baseMime = contentTypeHeader?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (baseMime.startsWith('image/')) return baseMime;
  if (allowVideo && baseMime.startsWith('video/')) return baseMime;
  if (!baseMime || baseMime === 'application/octet-stream' || baseMime.startsWith('binary/')) {
    let pathname: string;
    try {
      pathname = new URL(mediaUrl).pathname.toLowerCase();
    } catch {
      pathname = mediaUrl.toLowerCase();
    }
    const dot = pathname.lastIndexOf('.');
    const ext = dot >= 0 ? pathname.slice(dot) : '';
    const guessed = EXT_MIME_MAP[ext];
    if (guessed?.startsWith('image/')) return guessed;
    if (allowVideo && guessed?.startsWith('video/')) return guessed;
    return allowVideo ? null : 'image/png';
  }
  return null;
}

async function readStreamWithCap(
  resp: Response,
  maxBytes: number,
): Promise<Uint8Array | 'oversized' | null> {
  const contentLength = Number.parseInt(resp.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await resp.body?.cancel().catch(() => undefined);
    return 'oversized';
  }
  if (!resp.body) {
    const bytes = new Uint8Array(await resp.arrayBuffer());
    if (bytes.byteLength === 0) return null;
    return bytes.byteLength > maxBytes ? 'oversized' : bytes;
  }
  const reader = (resp.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value;
      if (!chunk || chunk.byteLength === 0) continue;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return 'oversized';
      }
      chunks.push(chunk);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  }
  if (total === 0) return null;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function fetchDirectSafe(params: {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly allowVideo: boolean;
  readonly networkGuard: RunnerNetworkGuard;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}): Promise<FetchMediaOutcome> {
  let currentUrl = params.url;
  const currentHeaders = { ...params.headers };

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!(await params.networkGuard.isSafeUrl(currentUrl))) {
      return { kind: 'failed', reason: 'unsafe_url' };
    }
    const timeoutSignal = AbortSignal.timeout(params.timeoutMs);
    const signal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;
    let resp: Response;
    try {
      resp = await fetch(currentUrl, {
        headers: currentHeaders,
        redirect: 'manual',
        signal,
      });
    } catch {
      return { kind: 'failed', reason: 'network_error' };
    }

    if (REDIRECT_STATUSES.has(resp.status)) {
      const loc = resp.headers.get('location')?.trim();
      await resp.body?.cancel().catch(() => undefined);
      if (!loc || hop === MAX_REDIRECTS) {
        return { kind: 'failed', reason: 'redirect_limit' };
      }
      let nextUrl: string;
      try {
        nextUrl = new URL(loc, currentUrl).toString();
      } catch {
        return { kind: 'failed', reason: 'invalid_redirect' };
      }
      if (new URL(nextUrl).origin !== new URL(currentUrl).origin) {
        delete currentHeaders['cookie'];
      }
      currentUrl = nextUrl;
      continue;
    }

    if (!resp.ok) {
      await resp.body?.cancel().catch(() => undefined);
      return { kind: 'failed', reason: `http_${String(resp.status)}` };
    }

    const mimeType = inferMediaMimeType(
      resp.headers.get('content-type'),
      currentUrl,
      params.allowVideo,
    );
    if (!mimeType) {
      await resp.body?.cancel().catch(() => undefined);
      return { kind: 'failed', reason: 'invalid_mime' };
    }

    const bytes = await readStreamWithCap(resp, MAX_CLOUD_BLOB_BYTES);
    if (bytes === 'oversized') return { kind: 'oversized' };
    if (!bytes) return { kind: 'failed', reason: 'empty_body' };
    return { kind: 'ok', bytes, mimeType };
  }

  return { kind: 'failed', reason: 'redirect_limit' };
}

export async function fetchViaProxySafe(params: {
  readonly apiCtx: APIRequestContext;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly allowVideo: boolean;
  readonly networkGuard: RunnerNetworkGuard;
  readonly timeoutMs: number;
}): Promise<FetchMediaOutcome> {
  let currentUrl = params.url;
  const currentHeaders = { ...params.headers };

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!(await params.networkGuard.isSafeUrl(currentUrl))) {
      return { kind: 'failed', reason: 'unsafe_url' };
    }
    let resp;
    try {
      resp = await params.apiCtx.get(currentUrl, {
        headers: currentHeaders,
        maxRedirects: 0,
        timeout: params.timeoutMs,
      });
    } catch {
      return { kind: 'failed', reason: 'network_error' };
    }

    const status = resp.status();
    const resHeaders = resp.headers();
    if (REDIRECT_STATUSES.has(status)) {
      const loc = resHeaders['location']?.trim();
      await resp.dispose().catch(() => undefined);
      if (!loc || hop === MAX_REDIRECTS) return { kind: 'failed', reason: 'redirect_limit' };
      let nextUrl: string;
      try {
        nextUrl = new URL(loc, currentUrl).toString();
      } catch {
        return { kind: 'failed', reason: 'invalid_redirect' };
      }
      if (new URL(nextUrl).origin !== new URL(currentUrl).origin) {
        delete currentHeaders['cookie'];
      }
      currentUrl = nextUrl;
      continue;
    }

    if (!resp.ok()) {
      await resp.dispose().catch(() => undefined);
      return { kind: 'failed', reason: `http_${String(status)}` };
    }

    const declaredLen = Number.parseInt(resHeaders['content-length'] ?? '', 10);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_CLOUD_BLOB_BYTES) {
      await resp.dispose().catch(() => undefined);
      return { kind: 'oversized' };
    }

    const mimeType = inferMediaMimeType(resHeaders['content-type'], currentUrl, params.allowVideo);
    if (!mimeType) {
      await resp.dispose().catch(() => undefined);
      return { kind: 'failed', reason: 'invalid_mime' };
    }

    const body = await resp.body().catch(() => null);
    await resp.dispose().catch(() => undefined);
    if (!body || body.byteLength === 0) return { kind: 'failed', reason: 'empty_body' };
    if (body.byteLength > MAX_CLOUD_BLOB_BYTES) return { kind: 'oversized' };
    return { kind: 'ok', bytes: new Uint8Array(body), mimeType };
  }

  return { kind: 'failed', reason: 'redirect_limit' };
}
