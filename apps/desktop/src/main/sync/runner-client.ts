import {
  BlobCheckResponseSchema,
  ClaimClipJobResponseSchema,
  ClipJobDtoSchema,
  ClipJobLeaseSchema,
  DeviceInfoSchema,
  SubmitHtmlSnapshotResponseSchema,
  ok,
  throwAppError,
  type ClaimedClipJob,
  type ClipJobLease,
  type CompleteClipJobRequest,
  type FailClipJobRequest,
  type ReportClipJobGateRequest,
  type CleanRequest,
} from '@clipopo/shared';
import { z } from 'zod';
import { ClipJobsClient, type ClipJobAccount } from './clip-jobs-client.js';
import { requestEnvelope, type CloudApiClient } from './cloud-client.js';

function jobPath(lease: ClipJobLease) {
  return 'runner/jobs/' + encodeURIComponent(lease.jobId) + '/';
}

export function checkClaim(account: ClipJobAccount, claimed: ClaimedClipJob, expectedId?: string) {
  const { job, lease } = claimed;
  if (
    job.userId !== account.session.user.id ||
    job.id !== lease.jobId ||
    (expectedId !== undefined && job.id !== expectedId) ||
    job.pool !== 'article' ||
    lease.ownerId !== 'device:' + account.session.device.id ||
    (job.status !== 'leased' && job.status !== 'capturing') ||
    job.lease.ownerId !== lease.ownerId ||
    job.lease.expiresAt !== lease.expiresAt ||
    Date.parse(lease.expiresAt) <= Date.now()
  ) {
    throwAppError('CONFLICT', '任务已过期或不属于本机。');
  }
}

export class RunnerClient extends ClipJobsClient {
  async heartbeat(account: ClipJobAccount) {
    const { device } = await this.request(
      account,
      'devices/heartbeat',
      z.object({ device: DeviceInfoSchema }),
      {},
    );
    if (device.id !== account.session.device.id || device.userId !== account.session.user.id)
      throwAppError('UNAUTHORIZED', '当前设备已更改，请重新登录。');
    return device;
  }
  async claim(account: ClipJobAccount) {
    const { claimed } = await this.request(
      account,
      'runner/jobs/claim',
      ClaimClipJobResponseSchema,
      { pools: ['article'] },
    );
    if (claimed) checkClaim(account, claimed);
    return claimed;
  }
  async renew(account: ClipJobAccount, lease: ClipJobLease) {
    const { lease: next } = await this.request(
      account,
      jobPath(lease) + 'renew',
      z.object({ lease: ClipJobLeaseSchema }),
      { leaseId: lease.leaseId },
    );
    if (
      next.jobId !== lease.jobId ||
      next.ownerId !== lease.ownerId ||
      next.leaseId !== lease.leaseId
    )
      throwAppError('CONFLICT', '任务已移交。');
    return next;
  }
  snapshot(account: ClipJobAccount, lease: ClipJobLease, snapshot: CleanRequest) {
    return this.request(account, jobPath(lease) + 'snapshot', SubmitHtmlSnapshotResponseSchema, {
      leaseId: lease.leaseId,
      snapshot,
    });
  }
  gate(
    account: ClipJobAccount,
    lease: ClipJobLease,
    details: Omit<ReportClipJobGateRequest, 'leaseId'>,
  ) {
    return this.request(account, jobPath(lease) + 'gate', z.object({ job: ClipJobDtoSchema }), {
      leaseId: lease.leaseId,
      ...details,
    });
  }
  fail(account: ClipJobAccount, lease: ClipJobLease, details: Omit<FailClipJobRequest, 'leaseId'>) {
    return this.request(account, jobPath(lease) + 'fail', z.object({ job: ClipJobDtoSchema }), {
      leaseId: lease.leaseId,
      ...details,
    });
  }
  async complete(
    account: ClipJobAccount,
    lease: ClipJobLease,
    mediaUpdates: CompleteClipJobRequest['mediaUpdates'],
  ) {
    const { job } = await this.request(
      account,
      jobPath(lease) + 'complete',
      z.object({ job: ClipJobDtoSchema }),
      { leaseId: lease.leaseId, mediaUpdates },
    );
    if (job.id !== lease.jobId || job.userId !== account.session.user.id)
      throwAppError('CONFLICT', '服务器返回的任务与当前任务不一致。');
    return job;
  }
  blobs(
    { session, signal }: ClipJobAccount,
    lease: ClipJobLease,
  ): Pick<CloudApiClient, 'checkBlobs' | 'uploadBlob'> {
    const url = session.serverUrl.replace(/\/+$/, '') + '/v1/' + jobPath(lease) + 'blobs/';
    const headers = { authorization: 'Bearer ' + session.accessToken, 'x-lease-id': lease.leaseId };
    return {
      checkBlobs: (_, hashes) =>
        requestEnvelope(
          this.fetchImpl,
          url + 'check',
          {
            method: 'POST',
            redirect: 'error',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ hashes }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
          },
          BlobCheckResponseSchema,
        ),
      uploadBlob: async (_, hash, data, mimeType) => {
        const result = await requestEnvelope(
          this.fetchImpl,
          url + encodeURIComponent(hash),
          {
            method: 'PUT',
            redirect: 'error',
            headers: { ...headers, 'content-type': mimeType },
            body: Buffer.from(data),
            signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
          },
          z.object({ hash: z.literal(hash), byteSize: z.literal(data.byteLength) }),
        );
        return result.ok ? ok(undefined) : result;
      },
    };
  }
}
