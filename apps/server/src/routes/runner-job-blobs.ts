import { createHash } from 'node:crypto';
import type { CloudBlobStoragePort } from '@clipopo/core';
import {
  BlobCheckRequestSchema,
  BlobHashHexSchema,
  throwAppError,
  toAppException,
  type BlobCheckResponse,
  type SiteSpecsResponse,
} from '@clipopo/shared';
import type { Hono } from 'hono';
import type { SiteSpecRegistry } from '../clip/site-spec-registry.js';
import type { ServerAppVariables } from '../http.js';
import type {
  BlobRepository,
  ClipJobRepository,
  RunnerClaimCaller,
} from '../repositories/types.js';
import { BODY_LIMITS, createBodyLimitMiddleware } from './body-limit.js';
import { okEnvelope, parseJsonBody, type ServerContext } from './helpers.js';

const MAX_BLOB_BYTES = BODY_LIMITS.blobUpload;

function requireLeaseIdHeader(c: ServerContext): string {
  const leaseId = c.req.header('x-lease-id')?.trim();
  if (!leaseId || leaseId.length > 128) {
    throwAppError('INVALID_INPUT', 'Missing or invalid x-lease-id header', { retryable: false });
  }
  return leaseId;
}

function normalizeHashOrThrow(rawHash: string): string {
  const parsed = BlobHashHexSchema.safeParse(rawHash);
  if (!parsed.success) {
    throwAppError('INVALID_INPUT', 'Invalid sha256 blob hash', { retryable: false });
  }
  return parsed.data.toLowerCase();
}

export function registerRunnerAuxRoutes(
  router: Hono<{ Variables: ServerAppVariables }>,
  deps: {
    readonly resolveCaller: (c: ServerContext) => Promise<RunnerClaimCaller>;
    readonly clipJobRepo: ClipJobRepository;
    readonly blobRepo: BlobRepository;
    readonly blobStorage: CloudBlobStoragePort;
    readonly siteSpecRegistry: SiteSpecRegistry;
    readonly clock: () => Date;
  },
): void {
  router.get('/site-specs', async (c) => {
    await deps.resolveCaller(c);
    const specs = deps.siteSpecRegistry.getSpecs();
    const payload: SiteSpecsResponse = {
      version: deps.siteSpecRegistry.getVersion(),
      count: specs.length,
      specs: [...specs],
    };
    return okEnvelope(c, payload, 200);
  });

  router.post(
    '/:jobId/blobs/check',
    createBodyLimitMiddleware(BODY_LIMITS.blobCheck),
    async (c) => {
      const caller = await deps.resolveCaller(c);
      const leaseId = requireLeaseIdHeader(c);
      const { userId } = await deps.clipJobRepo.verifyActiveLeaseOwner(
        c.req.param('jobId'),
        caller,
        leaseId,
        deps.clock(),
      );
      const input = await parseJsonBody(c, BlobCheckRequestSchema);
      const normalized = [...new Set(input.hashes.map((h) => h.toLowerCase()))];
      const existing = await deps.blobRepo.findExistingHashes(userId, normalized);
      const existingSet = new Set(existing);
      const missing = normalized.filter((h) => !existingSet.has(h));
      const payload: BlobCheckResponse = { existing, missing };
      return okEnvelope(c, payload, 200);
    },
  );

  router.put(
    '/:jobId/blobs/:hash',
    createBodyLimitMiddleware(BODY_LIMITS.blobUpload),
    async (c) => {
      const caller = await deps.resolveCaller(c);
      const leaseId = requireLeaseIdHeader(c);
      const hash = normalizeHashOrThrow(c.req.param('hash'));
      const { userId } = await deps.clipJobRepo.verifyActiveLeaseOwner(
        c.req.param('jobId'),
        caller,
        leaseId,
        deps.clock(),
      );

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

      const existing = await deps.blobRepo.getBlob(userId, hash);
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
      const storageKey = `${userId}/${hash.slice(0, 2)}/${hash}`;
      const putResult = await deps.blobStorage.put(storageKey, bytes, mimeType);
      if (!putResult.ok) {
        throw toAppException(putResult.error);
      }

      const saved = await deps.blobRepo.upsertBlob({
        userId,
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
}
