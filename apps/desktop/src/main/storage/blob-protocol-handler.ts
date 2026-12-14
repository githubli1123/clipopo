import type { BlobReadRange, LoggerPort } from '@clipopo/core';
import { BlobHashHexSchema, type AppError, type BlobHash, type Result } from '@clipopo/shared';
import type { CloudBlobResolver } from './cloud-blob-resolver.js';

export const CLIPOPO_BLOB_SCHEME = 'clipopo-blob';
export const CLIPOPO_BLOB_HOST = 'blob';
export const BLOB_REASON_HEADER = 'x-clipopo-blob-reason';

export interface BlobProtocolHandlerOptions {
  readonly resolver?: Pick<CloudBlobResolver, 'ensureLocal'>;
  readonly logger?: LoggerPort;
}

export interface BlobProtocolStore {
  getBlobStat(
    hash: string,
  ): Promise<{ readonly byteSize: number; readonly mimeType: string } | null>;
  openStream(
    hash: BlobHash,
    range?: BlobReadRange,
  ): Promise<Result<AsyncIterable<Uint8Array>, AppError>>;
}

export type ParsedByteRange =
  | { readonly kind: 'ignored' }
  | { readonly kind: 'unsatisfiable' }
  | { readonly kind: 'range'; readonly start: number; readonly endInclusive: number };

export function extractHashFromBlobUrl(rawUrl: string): BlobHash | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== `${CLIPOPO_BLOB_SCHEME}:`) {
      return null;
    }
    const pathSegment = parsed.pathname.replace(/^\/+|\/+$/g, '');
    const candidate =
      parsed.hostname.toLowerCase() === CLIPOPO_BLOB_HOST
        ? pathSegment
        : parsed.hostname || pathSegment;
    const validated = BlobHashHexSchema.safeParse(candidate);
    return validated.success ? (validated.data.toLowerCase() as BlobHash) : null;
  } catch {
    return null;
  }
}

export function parseByteRange(rangeHeader: string, totalSize: number): ParsedByteRange {
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) {
    return { kind: 'ignored' };
  }
  const spec = trimmed.slice('bytes='.length).trim();
  if (!spec || spec.includes(',')) {
    return { kind: 'ignored' };
  }
  if (totalSize <= 0) {
    return { kind: 'unsatisfiable' };
  }

  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) {
    return { kind: 'unsatisfiable' };
  }

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (startStr === '') {
    if (!/^\d+$/.test(endStr)) {
      return { kind: 'unsatisfiable' };
    }
    const suffixLen = Number.parseInt(endStr, 10);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) {
      return { kind: 'unsatisfiable' };
    }
    const start = Math.max(0, totalSize - suffixLen);
    return { kind: 'range', start, endInclusive: totalSize - 1 };
  }

  if (!/^\d+$/.test(startStr)) {
    return { kind: 'unsatisfiable' };
  }
  const start = Number.parseInt(startStr, 10);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return { kind: 'unsatisfiable' };
  }

  if (endStr === '') {
    return { kind: 'range', start, endInclusive: totalSize - 1 };
  }
  if (!/^\d+$/.test(endStr)) {
    return { kind: 'unsatisfiable' };
  }
  const rawEnd = Number.parseInt(endStr, 10);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) {
    return { kind: 'unsatisfiable' };
  }

  return { kind: 'range', start, endInclusive: Math.min(rawEnd, totalSize - 1) };
}

function asyncIterableToReadableStream(
  iterable: AsyncIterable<Uint8Array>,
): ReadableStream<Uint8Array> {
  const iterator = iterable[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller): Promise<void> {
      const step = await iterator.next();
      if (step.done) {
        controller.close();
        return;
      }
      controller.enqueue(step.value);
    },
    async cancel(): Promise<void> {
      await iterator.return?.();
    },
  });
}

function createErrorResponse(status: number, reason: string, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      [BLOB_REASON_HEADER]: reason,
    },
  });
}

function isRetryRequest(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).searchParams.has('retry');
  } catch {
    return false;
  }
}

export async function handleBlobProtocolRequest(
  store: BlobProtocolStore,
  request: Request,
  options?: BlobProtocolHandlerOptions,
): Promise<Response> {
  const hash = extractHashFromBlobUrl(request.url);
  if (!hash) {
    return createErrorResponse(400, 'invalid_hash', 'Invalid blob hash');
  }

  let info = await store.getBlobStat(hash);
  if (!info) {
    if (request.method === 'GET' && options?.resolver) {
      const outcome = await options.resolver.ensureLocal(hash, {
        source: 'protocol',
        forceRetry: isRetryRequest(request.url),
      });
      if (!outcome.ok) {
        return createErrorResponse(outcome.status, outcome.reason, outcome.message);
      }
      info = await store.getBlobStat(hash);
    }
    if (!info) {
      options?.logger?.debug('blob not found locally', { hash, method: request.method });
      return createErrorResponse(404, 'local_not_found', 'Blob not found');
    }
  }

  const baseHeaders: Record<string, string> = {
    'content-type': info.mimeType,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=31536000, immutable',
  };

  const rangeHeader = request.headers.get('range');
  const parsedRange = rangeHeader ? parseByteRange(rangeHeader, info.byteSize) : null;

  if (parsedRange?.kind === 'unsatisfiable') {
    return new Response('Range Not Satisfiable', {
      status: 416,
      headers: {
        ...baseHeaders,
        'content-range': `bytes */${info.byteSize}`,
      },
    });
  }

  if (parsedRange?.kind === 'range') {
    const length = parsedRange.endInclusive - parsedRange.start + 1;
    const headers = {
      ...baseHeaders,
      'content-range': `bytes ${parsedRange.start}-${parsedRange.endInclusive}/${info.byteSize}`,
      'content-length': String(length),
    };
    if (request.method === 'HEAD') {
      return new Response(null, { status: 206, headers });
    }
    const streamRes = await store.openStream(hash, {
      start: parsedRange.start,
      endInclusive: parsedRange.endInclusive,
    });
    if (!streamRes.ok) {
      const status = streamRes.error.code === 'NOT_FOUND' ? 404 : 500;
      return createErrorResponse(
        status,
        status === 404 ? 'local_not_found' : 'storage_error',
        streamRes.error.message,
      );
    }
    return new Response(asyncIterableToReadableStream(streamRes.value), {
      status: 206,
      headers,
    });
  }

  const headers = {
    ...baseHeaders,
    'content-length': String(info.byteSize),
  };
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }
  if (info.byteSize === 0) {
    return new Response(new Uint8Array(0), { status: 200, headers });
  }
  const streamRes = await store.openStream(hash);
  if (!streamRes.ok) {
    const status = streamRes.error.code === 'NOT_FOUND' ? 404 : 500;
    return createErrorResponse(
      status,
      status === 404 ? 'local_not_found' : 'storage_error',
      streamRes.error.message,
    );
  }
  return new Response(asyncIterableToReadableStream(streamRes.value), {
    status: 200,
    headers,
  });
}
