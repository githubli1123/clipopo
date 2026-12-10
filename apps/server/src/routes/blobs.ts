import { createHash } from 'node:crypto';
import type { CloudBlobStoragePort } from '@clipopo/core';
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
}): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();

  router.use('*', deps.authMiddleware);

  router.post('/check', createBodyLimitMiddleware(BODY_LIMITS.blobCheck), async (c) => {
    const authUser = requireAuthUser(c);
    const input = await parseJsonBody(c, BlobCheckRequestSchema);
    const normalized = [...new Set(input.hashes.map((h) => h.toLowerCase()))];
    const existing = await deps.blobRepo.findExistingHashes(authUser.userId, normalized);
    const existingSet = new Set(existing);
    const missing = normalized.filter((h) => !existingSet.has(h));
    const payload: BlobCheckResponse = { existing, missing };
    return okEnvelope(c, payload, 200);
  });

  router.put('/:hash', createBodyLimitMiddleware(BODY_LIMITS.blobUpload), async (c) => {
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
  });

  router.get('/:hash', async (c) => {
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
