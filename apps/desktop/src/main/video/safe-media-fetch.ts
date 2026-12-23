import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { dirname } from 'node:path';
import { createAppError, err, ok, type AppError, type Result } from '@clipopo/shared';
import { isSafeExternalUrl } from '../clip/capturer-security.js';

export const DEFAULT_HARD_MEDIA_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MULTIPART_TLDS = new Set([
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'co.uk',
  'org.uk',
  'ac.uk',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.hk',
  'com.tw',
  'com.au',
  'com.sg',
  'com.br',
]);

function extractRegistrableSite(hostname: string): string {
  const clean = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!clean || isIP(clean) !== 0) {
    return clean;
  }
  const labels = clean.split('.').filter(Boolean);
  if (labels.length <= 2) {
    return clean;
  }
  const tail2 = labels.slice(-2).join('.');
  if (MULTIPART_TLDS.has(tail2) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  return tail2;
}

export function isSameRootSite(urlA: string, urlB: string): boolean {
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    const siteA = extractRegistrableSite(a.hostname);
    const siteB = extractRegistrableSite(b.hostname);
    return Boolean(siteA) && siteA === siteB;
  } catch {
    return false;
  }
}

function stripSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (lower === 'cookie' || lower === 'authorization') {
      continue;
    }
    out[k] = v;
  }
  return out;
}

export async function fetchSafeExternal(params: {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly cookieSourceUrl?: string;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly maxRedirects?: number;
}): Promise<Result<{ readonly resp: Response; readonly finalUrl: string }, AppError>> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const maxRedirects = params.maxRedirects ?? 5;
  let currentUrl = params.url.trim();

  if (!isSafeExternalUrl(currentUrl)) {
    return err(
      createAppError('INVALID_INPUT', 'Blocked unsafe external media URL', { retryable: false }),
    );
  }

  let currentHeaders: Record<string, string> = params.headers ? { ...params.headers } : {};
  if (params.cookieSourceUrl && !isSameRootSite(params.cookieSourceUrl, currentUrl)) {
    currentHeaders = stripSensitiveHeaders(currentHeaders);
  }

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const resp = await fetchImpl(currentUrl, {
      headers: Object.keys(currentHeaders).length > 0 ? currentHeaders : undefined,
      redirect: 'manual',
      signal: params.signal ?? AbortSignal.timeout(30 * 60_000),
    });

    if (!REDIRECT_STATUSES.has(resp.status)) {
      return ok({ resp, finalUrl: currentUrl });
    }
    const location = resp.headers.get('location')?.trim();
    if (!location) {
      return ok({ resp, finalUrl: currentUrl });
    }
    await resp.body?.cancel().catch(() => undefined);

    if (hop === maxRedirects) {
      return err(createAppError('INTERNAL_ERROR', '媒体下载重定向次数过多', { retryable: false }));
    }

    let nextUrl: string;
    try {
      nextUrl = new URL(location, currentUrl).toString();
    } catch {
      return err(
        createAppError('INVALID_INPUT', 'Blocked invalid media redirect URL', { retryable: false }),
      );
    }
    if (!isSafeExternalUrl(nextUrl)) {
      return err(
        createAppError('INVALID_INPUT', 'Blocked unsafe media redirect target', {
          retryable: false,
        }),
      );
    }
    if (new URL(nextUrl).origin !== new URL(currentUrl).origin) {
      currentHeaders = stripSensitiveHeaders(currentHeaders);
    }
    currentUrl = nextUrl;
  }

  return err(createAppError('INTERNAL_ERROR', '媒体下载重定向次数过多', { retryable: false }));
}

export type WriteResponseBodyResult =
  | {
      readonly ok: true;
      readonly value: { readonly outPath: string; readonly byteLength: number };
    }
  | {
      readonly ok: false;
      readonly error: AppError;
      readonly exceededMaxBytes?: boolean;
    };

function parseContentLength(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function writeChunkWithBackpressure(stream: WriteStream, chunk: Uint8Array): Promise<void> {
  if (stream.write(chunk)) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const cleanup = (): void => {
      stream.off('drain', onDrain);
      stream.off('error', onError);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

function finishWriteStream(stream: WriteStream): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    stream.once('finish', () => resolve());
    stream.once('error', (error: Error) => reject(error));
    stream.end();
  });
}

async function closeWriteStreamQuietly(stream: WriteStream | null): Promise<void> {
  if (!stream || stream.closed) {
    return;
  }
  await new Promise<void>((resolve) => {
    stream.once('error', () => undefined);
    stream.once('close', () => resolve());
    stream.destroy();
    if (stream.destroyed && stream.closed) {
      resolve();
    }
  });
}

export async function writeResponseBodyToFile(params: {
  readonly resp: Response;
  readonly outPath: string;
  readonly maxBytes?: number;
  readonly signal?: AbortSignal;
  readonly emptyMessage?: string;
  readonly maxBytesMessage?: string;
}): Promise<WriteResponseBodyResult> {
  const maxBytes = params.maxBytes ?? DEFAULT_HARD_MEDIA_DOWNLOAD_BYTES;
  const emptyMessage = params.emptyMessage ?? '媒体流返回空内容';
  const maxBytesMessage =
    params.maxBytesMessage ?? `媒体流超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB）`;

  const contentLength = parseContentLength(params.resp.headers.get('content-length'));
  if (contentLength !== null && contentLength > maxBytes) {
    await params.resp.body?.cancel().catch(() => undefined);
    return {
      ok: false,
      exceededMaxBytes: true,
      error: createAppError('INVALID_INPUT', maxBytesMessage, { retryable: false }),
    };
  }

  if (params.signal?.aborted) {
    await params.resp.body?.cancel().catch(() => undefined);
    return {
      ok: false,
      error: createAppError('FORBIDDEN', '媒体下载已取消', { retryable: true }),
    };
  }

  await mkdir(dirname(params.outPath), { recursive: true });

  if (!params.resp.body) {
    const bytes = new Uint8Array(await params.resp.arrayBuffer());
    if (bytes.byteLength === 0) {
      return {
        ok: false,
        error: createAppError('INTERNAL_ERROR', emptyMessage, { retryable: false }),
      };
    }
    if (bytes.byteLength > maxBytes) {
      return {
        ok: false,
        exceededMaxBytes: true,
        error: createAppError('INVALID_INPUT', maxBytesMessage, { retryable: false }),
      };
    }
    await writeFile(params.outPath, bytes);
    return { ok: true, value: { outPath: params.outPath, byteLength: bytes.byteLength } };
  }

  const reader = (params.resp.body as ReadableStream<Uint8Array>).getReader();
  const writer = createWriteStream(params.outPath);
  let writerOpen: WriteStream | null = writer;
  let writtenBytes = 0;

  const cleanupPartial = async (): Promise<void> => {
    await reader.cancel().catch(() => undefined);
    await closeWriteStreamQuietly(writerOpen);
    writerOpen = null;
    await rm(params.outPath, { force: true }).catch(() => undefined);
  };

  try {
    while (true) {
      if (params.signal?.aborted) {
        await cleanupPartial();
        return {
          ok: false,
          error: createAppError('FORBIDDEN', '媒体下载已取消', { retryable: true }),
        };
      }
      const chunkResult = await reader.read();
      if (chunkResult.done) {
        break;
      }
      const chunk = chunkResult.value;
      if (!chunk || chunk.byteLength === 0) {
        continue;
      }
      writtenBytes += chunk.byteLength;
      if (writtenBytes > maxBytes) {
        await cleanupPartial();
        return {
          ok: false,
          exceededMaxBytes: true,
          error: createAppError('INVALID_INPUT', maxBytesMessage, { retryable: false }),
        };
      }
      await writeChunkWithBackpressure(writer, chunk);
    }

    await finishWriteStream(writer);
    writerOpen = null;

    if (writtenBytes === 0) {
      await rm(params.outPath, { force: true }).catch(() => undefined);
      return {
        ok: false,
        error: createAppError('INTERNAL_ERROR', emptyMessage, { retryable: false }),
      };
    }
    return { ok: true, value: { outPath: params.outPath, byteLength: writtenBytes } };
  } catch (error: unknown) {
    await cleanupPartial();
    if (params.signal?.aborted) {
      return {
        ok: false,
        error: createAppError('FORBIDDEN', '媒体下载已取消', { retryable: true }),
      };
    }
    return {
      ok: false,
      error: createAppError(
        'INTERNAL_ERROR',
        error instanceof Error ? error.message : '媒体流写入失败',
        { retryable: true, cause: error },
      ),
    };
  }
}
