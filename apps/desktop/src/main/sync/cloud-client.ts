import { createHash, randomUUID } from 'node:crypto';
import {
  AuthSessionResponseSchema,
  BlobCheckResponseSchema,
  CleanResultSchema,
  createAppError,
  createResultEnvelopeSchema,
  DiagnosticReportUploadResponseSchema,
  err,
  ok,
  SiteSpecsResponseSchema,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
  SyncPushAckSchema,
  RestoreDocumentsResponseSchema,
  type PatchDocumentMediaRequest,
  type PatchDocumentMetadataRequest,
  type AppError,
  type AuthSessionResponse,
  type BlobCheckResponse,
  type CleanRequest,
  type CleanResult,
  type DiagnosticReportUploadRequest,
  type DiagnosticReportUploadResponse,
  type LoginRequest,
  type RegisterRequest,
  type Result,
  type SiteSpecsResponse,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
} from '@clipopo/shared';
import { z } from 'zod';
import type { DesktopAuthSession } from '../db/types.js';

function normalizeBaseUrl(serverUrl: string): string {
  return serverUrl.replace(/\/+$/, '');
}

function withTraceHeaders(
  headers: Record<string, string> = {},
  traceId?: string,
): Record<string, string> {
  const hasTrace = Object.keys(headers).some((k) => k.toLowerCase() === 'x-trace-id');
  return hasTrace ? headers : { 'x-trace-id': traceId ?? randomUUID(), ...headers };
}

function mapBlobHttpError(status: number, action: 'upload' | 'download'): AppError {
  if (status === 401) {
    return createAppError('UNAUTHORIZED', 'Authentication expired or invalid', {
      retryable: false,
    });
  }
  if (status === 403) {
    return createAppError('FORBIDDEN', `Blob ${action} forbidden`, { retryable: false });
  }
  if (status === 404) {
    return createAppError('NOT_FOUND', 'Remote blob not found', { retryable: false });
  }
  if (status === 429) {
    return createAppError('RATE_LIMITED', `Blob ${action} rate limited`, { retryable: true });
  }
  return createAppError('STORAGE_IO_ERROR', `Blob ${action} returned ${status}`, {
    retryable: status >= 500,
  });
}

export type FetchLike = typeof fetch;

async function requestEnvelope<T>(
  fetchImpl: FetchLike,
  url: string,
  init: Omit<RequestInit, 'headers'> & { readonly headers?: Record<string, string> },
  valueSchema: z.ZodType<T>,
): Promise<Result<T, AppError>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      headers: withTraceHeaders(init.headers),
      signal: init.signal ?? AbortSignal.timeout(20_000),
    });
  } catch (error: unknown) {
    return err(
      createAppError(
        'INTERNAL_ERROR',
        error instanceof Error ? error.message : 'Network request failed',
        { retryable: true, cause: error },
      ),
    );
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (error: unknown) {
    return err(
      createAppError('INTERNAL_ERROR', `Invalid server response (${response.status})`, {
        retryable: response.status >= 500,
        cause: error,
      }),
    );
  }

  const envelopeSchema = createResultEnvelopeSchema(valueSchema);
  const parsed = envelopeSchema.safeParse(json);
  if (!parsed.success) {
    return err(
      createAppError('INTERNAL_ERROR', `Malformed server envelope (${response.status})`, {
        retryable: false,
      }),
    );
  }

  if (!parsed.data.ok) {
    return err(parsed.data.error);
  }
  return ok(parsed.data.value);
}

export class CloudApiClient {
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  register(
    serverUrl: string,
    body: RegisterRequest,
  ): Promise<Result<AuthSessionResponse, AppError>> {
    return requestEnvelope(
      this.fetchImpl,
      `${normalizeBaseUrl(serverUrl)}/v1/auth/register`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      AuthSessionResponseSchema,
    );
  }

  login(serverUrl: string, body: LoginRequest): Promise<Result<AuthSessionResponse, AppError>> {
    return requestEnvelope(
      this.fetchImpl,
      `${normalizeBaseUrl(serverUrl)}/v1/auth/login`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      AuthSessionResponseSchema,
    );
  }

  clean(session: DesktopAuthSession, body: CleanRequest): Promise<Result<CleanResult, AppError>> {
    return requestEnvelope(
      this.fetchImpl,
      `${normalizeBaseUrl(session.serverUrl)}/v1/clean`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.accessToken}`,
        },
        body: JSON.stringify(body),
      },
      CleanResultSchema,
    );
  }

  getSiteSpecs(session: DesktopAuthSession): Promise<Result<SiteSpecsResponse, AppError>> {
    return requestEnvelope(
      this.fetchImpl,
      `${normalizeBaseUrl(session.serverUrl)}/v1/clip/site-specs`,
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${session.accessToken}`,
        },
      },
      SiteSpecsResponseSchema,
    );
  }

  checkBlobs(
    session: DesktopAuthSession,
    hashes: readonly string[],
  ): Promise<Result<BlobCheckResponse, AppError>> {
    return requestEnvelope(
      this.fetchImpl,
      `${normalizeBaseUrl(session.serverUrl)}/v1/blobs/check`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.accessToken}`,
        },
        body: JSON.stringify({ hashes }),
      },
      BlobCheckResponseSchema,
    );
  }

  async uploadBlob(
    session: DesktopAuthSession,
    hash: string,
    data: Uint8Array,
    mimeType: string,
  ): Promise<Result<void, AppError>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${normalizeBaseUrl(session.serverUrl)}/v1/blobs/${hash}`, {
        method: 'PUT',
        headers: withTraceHeaders({
          'content-type': mimeType,
          authorization: `Bearer ${session.accessToken}`,
        }),
        body: Buffer.from(data),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error: unknown) {
      return err(
        createAppError('INTERNAL_ERROR', 'Blob upload failed', { retryable: true, cause: error }),
      );
    }

    if (!response.ok) {
      return err(mapBlobHttpError(response.status, 'upload'));
    }
    return ok(undefined);
  }

  async downloadBlob(
    session: DesktopAuthSession,
    hash: string,
  ): Promise<Result<{ readonly data: Uint8Array; readonly mimeType: string }, AppError>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${normalizeBaseUrl(session.serverUrl)}/v1/blobs/${hash}`, {
        method: 'GET',
        headers: withTraceHeaders({
          authorization: `Bearer ${session.accessToken}`,
        }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error: unknown) {
      return err(
        createAppError('INTERNAL_ERROR', 'Blob download failed', { retryable: true, cause: error }),
      );
    }

    if (!response.ok) {
      return err(mapBlobHttpError(response.status, 'download'));
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    const actualHash = createHash('sha256').update(bytes).digest('hex');
    if (actualHash !== hash.toLowerCase()) {
      return err(
        createAppError('STORAGE_IO_ERROR', `Downloaded blob integrity mismatch for ${hash}`, {
          retryable: true,
        }),
      );
    }
    const mimeType =
      response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
    return ok({ data: bytes, mimeType });
  }

  pushSync(
    session: DesktopAuthSession,
    body: SyncPushRequest,
  ): Promise<Result<SyncPushResponse, AppError>> {
    return requestEnvelope(
      this.fetchImpl,
      `${normalizeBaseUrl(session.serverUrl)}/v1/sync/push`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.accessToken}`,
        },
        body: JSON.stringify(body),
      },
      SyncPushResponseSchema,
    );
  }

  pullSync(
    session: DesktopAuthSession,
    cursor: number,
    limit = 100,
  ): Promise<Result<SyncPullResponse, AppError>> {
    return requestEnvelope(
      this.fetchImpl,
      `${normalizeBaseUrl(session.serverUrl)}/v1/sync/pull?cursor=${cursor}&limit=${limit}`,
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${session.accessToken}`,
        },
      },
      SyncPullResponseSchema,
    );
  }

  private documentAction(
    session: DesktopAuthSession,
    id: string,
    action: 'metadata' | 'media' | 'rollback',
    body?: PatchDocumentMetadataRequest | PatchDocumentMediaRequest,
  ) {
    return requestEnvelope(
      this.fetchImpl,
      `${normalizeBaseUrl(session.serverUrl)}/v1/sync/documents/${encodeURIComponent(id)}/${action}`,
      {
        method: action === 'rollback' ? 'POST' : 'PATCH',
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      z.object({ ack: SyncPushAckSchema }),
    );
  }

  patchMetadata(session: DesktopAuthSession, id: string, patch: PatchDocumentMetadataRequest) {
    return this.documentAction(session, id, 'metadata', patch);
  }

  patchMedia(session: DesktopAuthSession, id: string, patch: PatchDocumentMediaRequest) {
    return this.documentAction(session, id, 'media', patch);
  }

  rollback(session: DesktopAuthSession, id: string) {
    return this.documentAction(session, id, 'rollback');
  }

  restore(session: DesktopAuthSession, id: string) {
    return requestEnvelope(
      this.fetchImpl,
      `${normalizeBaseUrl(session.serverUrl)}/v1/sync/restore`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ids: [id] }),
      },
      RestoreDocumentsResponseSchema,
    );
  }

  uploadDiagnosticReport(
    session: DesktopAuthSession,
    body: DiagnosticReportUploadRequest,
  ): Promise<Result<DiagnosticReportUploadResponse, AppError>> {
    return requestEnvelope(
      this.fetchImpl,
      `${normalizeBaseUrl(session.serverUrl)}/v1/diagnostics/reports`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.accessToken}`,
        },
        body: JSON.stringify(body),
      },
      DiagnosticReportUploadResponseSchema,
    );
  }
}
