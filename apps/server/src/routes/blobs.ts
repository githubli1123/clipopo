import { createHash } from 'node:crypto';
import { parseByteRange, type CloudBlobStoragePort } from '@clipopo/core';
import {
  BlobCheckRequestSchema,
  BlobHashHexSchema,
  throwAppError,
  toAppException,
  type BlobCheckResponse,
} from '@clipopo/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import type { ServerAppVariables } from '../http.js';
import type { BlobRepository } from '../repositories/types.js';
import {
  buildBlobDownloadUrl,
  verifyLocalBlobDownloadToken,
  type BlobS3PresignConfig,
} from '../storage/blob-download-token.js';
import { BODY_LIMITS, createBodyLimitMiddleware } from './body-limit.js';
import { okEnvelope, parseJsonBody, requireAuthUser } from './helpers.js';

const MAX_BLOB_BYTES = BODY_LIMITS.blobUpload;

function normalizeHashOrThrow(rawHash: string): string {
  const parsed = BlobHashHexSchema.safeParse(rawHash);
  if (!parsed.success) {
    throwAppError('INVALID_INPUT', 'Invalid sha256 blob hash', { retryable: false });
  }
  return parsed.data.toLowerCase();
}

export function createBlobRoutes(deps: {
  readonly blobRepo: BlobRepository;
  readonly blobStorage: CloudBlobStoragePort;
  readonly authMiddleware: MiddlewareHandler<{ Variables: ServerAppVariables }>;
  readonly jwtSecret: string;
  readonly presignExpiresSec?: number;
  readonly s3Presign?: BlobS3PresignConfig;
  readonly clock?: () => Date;
}): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();
  const nowFn = deps.clock ?? (() => new Date());
  const expiresSec = deps.presignExpiresSec ?? 300;

  router.post(
    '/check',
    deps.authMiddleware,
    createBodyLimitMiddleware(BODY_LIMITS.blobCheck),
    async (c) => {
      const authUser = requireAuthUser(c);
      const input = await parseJsonBody(c, BlobCheckRequestSchema);
      const normalized = [...new Set(input.hashes.map((h) => h.toLowerCase()))];
      const existing = await deps.blobRepo.findExistingHashes(authUser.userId, normalized);
      const existingSet = new Set(existing);
      const missing = normalized.filter((h) => !existingSet.has(h));
      const payload: BlobCheckResponse = { existing, missing };
      return okEnvelope(c, payload, 200);
    },
  );

  // Registered before /:hash so short-lived signed downloads work without a Bearer token.
  router.get('/signed/:token', async (c) => {
    const token = c.req.param('token');
    const payload = verifyLocalBlobDownloadToken(token, deps.jwtSecret, nowFn());
    if (!payload) {
      throwAppError('UNAUTHORIZED', 'Invalid or expired blob download token', { retryable: false });
    }
    const meta = await deps.blobRepo.getBlob(payload.uid, payload.hash);
    if (!meta) {
      throwAppError('NOT_FOUND', 'Blob not found', { retryable: false });
    }
    const fetched = await deps.blobStorage.get(meta.storageKey);
    if (!fetched.ok) {
      throw toAppException(fetched.error);
    }
    const { data } = fetched.value;
    const size = data.byteLength;
    const headers = new Headers({
      'accept-ranges': 'bytes',
      'content-type': meta.mimeType,
      'content-length': String(size),
      'cache-control': `private, max-age=${expiresSec}`,
      'x-trace-id': c.get('traceId'),
    });
    // No validator is issued for these short-lived URLs, so If-Range needs a full response.
    const requested =
      c.req.method === 'GET' && !c.req.header('if-range') ? c.req.header('range') : undefined;
    const range = requested ? parseByteRange(requested, size) : null;
    if (range?.kind === 'unsatisfiable') {
      headers.set('content-range', `bytes */${size}`);
      headers.set('content-length', '0');
      return new Response(null, { status: 416, headers });
    }
    if (range?.kind === 'range') {
      const { start, endInclusive } = range;
      headers.set('content-range', `bytes ${start}-${endInclusive}/${size}`);
      headers.set('content-length', String(endInclusive - start + 1));
      return new Response(Buffer.from(data.subarray(start, endInclusive + 1)), {
        status: 206,
        headers,
      });
    }
    return new Response(Buffer.from(data), { headers });
  });

  router.get('/:hash/download-url', deps.authMiddleware, async (c) => {
    const authUser = requireAuthUser(c);
    const hash = normalizeHashOrThrow(c.req.param('hash'));
    const meta = await deps.blobRepo.getBlob(authUser.userId, hash);
    if (!meta) {
      throwAppError('NOT_FOUND', 'Blob not found', { retryable: false });
    }
    const origin = new URL(c.req.url).origin;
    const payload = buildBlobDownloadUrl({
      meta,
      requestOrigin: origin,
      secret: deps.jwtSecret,
      now: nowFn(),
      expiresInSeconds: expiresSec,
      s3Presign: deps.s3Presign,
    });
    return okEnvelope(c, payload, 200);
  });

  router.put(
    '/:hash',
    deps.authMiddleware,
    createBodyLimitMiddleware(BODY_LIMITS.blobUpload),
    async (c) => {
      const authUser = requireAuthUser(c);
      const hash = normalizeHashOrThrow(c.req.param('hash'));

      const contentLengthHeader = c.req.header('content-length');
      if (contentLengthHeader) {
        const declared = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(declared) && declared > MAX_BLOB_BYTES) {
          throwAppError('INVALID_INPUT', 'Blob exceeds 25MB size limit', { retryable: false });
        }
      }

      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_BLOB_BYTES) {
        throwAppError('INVALID_INPUT', 'Blob size must be between 1 byte and 25MB', {
          retryable: false,
        });
      }

      const actualHash = createHash('sha256').update(bytes).digest('hex');
      if (actualHash !== hash) {
        throwAppError('INVALID_INPUT', 'Blob content does not match sha256 hash', {
          retryable: false,
        });
      }

      const existing = await deps.blobRepo.getBlob(authUser.userId, hash);
      if (existing) {
        return okEnvelope(c, {
          hash: existing.hash,
          byteSize: existing.byteSize,
          mimeType: existing.mimeType,
          existed: true,
        });
      }

      const mimeType =
        c.req.header('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
      const storageKey = `${authUser.userId}/${hash.slice(0, 2)}/${hash}`;
      const putResult = await deps.blobStorage.put(storageKey, bytes, mimeType);
      if (!putResult.ok) {
        throw toAppException(putResult.error);
      }

      const saved = await deps.blobRepo.upsertBlob({
        userId: authUser.userId,
        hash,
        byteSize: bytes.byteLength,
        mimeType,
        storageKey,
      });

      return okEnvelope(c, {
        hash: saved.hash,
        byteSize: saved.byteSize,
        mimeType: saved.mimeType,
        existed: false,
      });
    },
  );

  router.get('/:hash', deps.authMiddleware, async (c) => {
    const authUser = requireAuthUser(c);
    const hash = normalizeHashOrThrow(c.req.param('hash'));
    const meta = await deps.blobRepo.getBlob(authUser.userId, hash);
    if (!meta) {
      throwAppError('NOT_FOUND', 'Blob not found', { retryable: false });
    }

    const fetched = await deps.blobStorage.get(meta.storageKey);
    if (!fetched.ok) {
      throw toAppException(fetched.error);
    }

    const traceId = c.get('traceId');
    return new Response(Buffer.from(fetched.value.data), {
      status: 200,
      headers: {
        'content-type': meta.mimeType,
        'content-length': String(fetched.value.data.byteLength),
        'cache-control': 'private, max-age=31536000, immutable',
        'x-trace-id': traceId,
      },
    });
  });

  return router;
}
