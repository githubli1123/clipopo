import {
  createAppError,
  toAppException,
  type AppErrorCode,
  type BlobCheckResponse,
  type ClaimClipJobResponse,
  type ClaimedClipJob,
  type CleanRequest,
  type ClipJobDto,
  type ClipJobCheckpoint,
  ClaimClipJobResponseSchema,
  type ClipJobGateReason,
  type ClipJobLease,
  type DocumentMediaItemPatch,
  type ResultEnvelope,
  type SiteSpecsResponse,
  type SubmitHtmlSnapshotResponse,
} from '@clipopo/shared';

export interface UploadedRunnerBlob {
  readonly hash: string;
  readonly byteSize: number;
  readonly mimeType: string;
  readonly existed: boolean;
}

export interface ServerRunnerClient {
  claimNextJob(
    pools?: readonly ('article' | 'video')[],
    signal?: AbortSignal,
  ): Promise<ClaimedClipJob | null>;
  renewLease(jobId: string, leaseId: string, signal?: AbortSignal): Promise<ClipJobLease>;
  getSiteSpecs(signal?: AbortSignal): Promise<SiteSpecsResponse>;
  submitSnapshot(
    jobId: string,
    leaseId: string,
    snapshot: CleanRequest,
    signal?: AbortSignal,
  ): Promise<SubmitHtmlSnapshotResponse>;
  checkBlobs(
    jobId: string,
    leaseId: string,
    hashes: readonly string[],
    signal?: AbortSignal,
  ): Promise<BlobCheckResponse>;
  uploadBlob(params: {
    readonly jobId: string;
    readonly leaseId: string;
    readonly hash: string;
    readonly bytes: Uint8Array;
    readonly mimeType: string;
    readonly signal?: AbortSignal;
  }): Promise<UploadedRunnerBlob>;
  saveVideo(
    lease: ClipJobLease,
    checkpoint: Extract<ClipJobCheckpoint, { stepName: 'video_capture' | 'video_duration' }>,
    signal: AbortSignal,
  ): Promise<void>;
  completeJob(
    jobId: string,
    leaseId: string,
    mediaUpdates: readonly DocumentMediaItemPatch[],
    signal?: AbortSignal,
  ): Promise<ClipJobDto>;
  reportGate(params: {
    readonly jobId: string;
    readonly leaseId: string;
    readonly gateReason: ClipJobGateReason;
    readonly title?: string;
    readonly finalUrl?: string;
    readonly message?: string;
    readonly signal?: AbortSignal;
  }): Promise<ClipJobDto>;
  failJob(params: {
    readonly jobId: string;
    readonly leaseId: string;
    readonly errorCode: AppErrorCode;
    readonly failedStage?: string;
    readonly errorMessage?: string;
    readonly signal?: AbortSignal;
  }): Promise<ClipJobDto>;
}

export interface ServerRunnerClientOptions {
  readonly serverUrl: string;
  readonly runnerToken: string;
  readonly ownerId: string;
  readonly fetchImpl?: typeof fetch;
}

function unwrapEnvelope<T>(res: Response, body: unknown): T {
  if (body && typeof body === 'object' && 'ok' in body) {
    const env = body as ResultEnvelope<T>;
    if (env.ok) {
      return env.value;
    }
    throw toAppException(env.error);
  }
  const code: AppErrorCode =
    res.status === 401
      ? 'UNAUTHORIZED'
      : res.status === 403
        ? 'FORBIDDEN'
        : res.status === 404
          ? 'NOT_FOUND'
          : res.status === 409
            ? 'CONFLICT'
            : res.status === 429
              ? 'RATE_LIMITED'
              : 'INTERNAL_ERROR';
  throw toAppException(
    createAppError(code, `Server returned HTTP ${String(res.status)}`, {
      retryable: res.status >= 500 || res.status === 429,
    }),
  );
}

export function createServerRunnerClient(options: ServerRunnerClientOptions): ServerRunnerClient {
  const baseUrl = options.serverUrl.replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  const baseHeaders = (extra?: Record<string, string>): Record<string, string> => ({
    authorization: `Bearer ${options.runnerToken}`,
    'x-runner-owner': options.ownerId,
    ...extra,
  });

  const requestJson = async <T>(
    path: string,
    init: {
      readonly method: 'GET' | 'POST';
      readonly body?: unknown;
      readonly extraHeaders?: Record<string, string>;
      readonly signal?: AbortSignal;
    },
  ): Promise<T> => {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method: init.method,
      headers: baseHeaders({
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...init.extraHeaders,
      }),
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: init.signal,
    });
    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
    return unwrapEnvelope<T>(res, parsed);
  };

  return {
    async claimNextJob(pools = ['article'], signal) {
      const data = await requestJson<ClaimClipJobResponse>('/v1/runner/jobs/claim', {
        method: 'POST',
        body: { pools: [...pools], ownerId: options.ownerId },
        signal,
      });
      const { claimed } = ClaimClipJobResponseSchema.parse(data);
      if (
        claimed &&
        (claimed.job.id !== claimed.lease.jobId ||
          claimed.lease.ownerId !== options.ownerId ||
          claimed.job.analysis ||
          !pools.includes(claimed.job.pool))
      )
        throw new Error('Invalid runner claim');
      return claimed;
    },

    async renewLease(jobId, leaseId, signal) {
      const data = await requestJson<{ readonly lease: ClipJobLease }>(
        `/v1/runner/jobs/${encodeURIComponent(jobId)}/renew`,
        { method: 'POST', body: { leaseId }, signal },
      );
      return data.lease;
    },

    getSiteSpecs(signal) {
      return requestJson<SiteSpecsResponse>('/v1/runner/jobs/site-specs', {
        method: 'GET',
        signal,
      });
    },

    submitSnapshot(jobId, leaseId, snapshot, signal) {
      return requestJson<SubmitHtmlSnapshotResponse>(
        `/v1/runner/jobs/${encodeURIComponent(jobId)}/snapshot`,
        { method: 'POST', body: { leaseId, snapshot }, signal },
      );
    },

    checkBlobs(jobId, leaseId, hashes, signal) {
      return requestJson<BlobCheckResponse>(
        `/v1/runner/jobs/${encodeURIComponent(jobId)}/blobs/check`,
        {
          method: 'POST',
          body: { hashes: [...hashes] },
          extraHeaders: { 'x-lease-id': leaseId },
          signal,
        },
      );
    },

    async uploadBlob(params) {
      const res = await fetchImpl(
        `${baseUrl}/v1/runner/jobs/${encodeURIComponent(params.jobId)}/blobs/${encodeURIComponent(params.hash)}`,
        {
          method: 'PUT',
          headers: baseHeaders({
            'x-lease-id': params.leaseId,
            'content-type': params.mimeType,
          }),
          body: Buffer.from(params.bytes),
          signal: params.signal,
        },
      );
      let parsed: unknown;
      try {
        parsed = await res.json();
      } catch {
        parsed = null;
      }
      return unwrapEnvelope<UploadedRunnerBlob>(res, parsed);
    },

    async saveVideo(lease, checkpoint, signal) {
      const result = await requestJson<{ saved: boolean }>(
        '/v1/runner/jobs/' + encodeURIComponent(lease.jobId) + '/checkpoint',
        { method: 'POST', body: { leaseId: lease.leaseId, checkpoint }, signal },
      );
      if (result.saved !== true) throw new Error('Video checkpoint not saved');
    },
    async completeJob(jobId, leaseId, mediaUpdates, signal) {
      const data = await requestJson<{ readonly job: ClipJobDto }>(
        `/v1/runner/jobs/${encodeURIComponent(jobId)}/complete`,
        { method: 'POST', body: { leaseId, mediaUpdates: [...mediaUpdates] }, signal },
      );
      return data.job;
    },

    async reportGate(params) {
      const data = await requestJson<{ readonly job: ClipJobDto }>(
        `/v1/runner/jobs/${encodeURIComponent(params.jobId)}/gate`,
        {
          method: 'POST',
          body: {
            leaseId: params.leaseId,
            gateReason: params.gateReason,
            ...(params.title ? { title: params.title } : {}),
            ...(params.finalUrl ? { finalUrl: params.finalUrl } : {}),
            ...(params.message ? { message: params.message } : {}),
          },
          signal: params.signal,
        },
      );
      return data.job;
    },

    async failJob(params) {
      const data = await requestJson<{ readonly job: ClipJobDto }>(
        `/v1/runner/jobs/${encodeURIComponent(params.jobId)}/fail`,
        {
          method: 'POST',
          body: {
            leaseId: params.leaseId,
            errorCode: params.errorCode,
            ...(params.failedStage ? { failedStage: params.failedStage } : {}),
            ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
          },
          signal: params.signal,
        },
      );
      return data.job;
    },
  };
}
