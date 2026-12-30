import {
  ClipJobDtoSchema,
  ListClipJobsResponseSchema,
  SubmitClipJobResultSchema,
  toAppException,
  type SubmitClipJob,
} from '@clipopo/shared';
import { z } from 'zod';
import type { DesktopAuthSession } from '../db/types.js';
import { requestEnvelope, type FetchLike } from './cloud-client.js';

const jobResponse = z.object({ job: ClipJobDtoSchema });

export interface ClipJobAccount {
  session: DesktopAuthSession;
  signal: AbortSignal;
}

export class ClipJobsClient {
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private async request<T>(
    { session, signal }: ClipJobAccount,
    path: string,
    schema: z.ZodType<T>,
    body?: object,
  ) {
    signal.throwIfAborted();
    const result = await requestEnvelope(
      this.fetchImpl,
      session.serverUrl.replace(/\/+$/, '') + '/v1/clip-jobs' + path,
      {
        method: body ? 'POST' : 'GET',
        headers: {
          authorization: 'Bearer ' + session.accessToken,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        body: body ? JSON.stringify(body) : undefined,
      },
      schema,
    );
    signal.throwIfAborted();
    if (!result.ok) throw toAppException(result.error);
    return result.value;
  }

  submit(account: ClipJobAccount, input: SubmitClipJob) {
    return this.request(account, '', SubmitClipJobResultSchema, input);
  }
  list(account: ClipJobAccount, cursor?: string) {
    const params = new URLSearchParams({ limit: '100' });
    if (cursor) params.set('cursor', cursor);
    return this.request(account, '?' + params.toString(), ListClipJobsResponseSchema);
  }
  async get(account: ClipJobAccount, id: string) {
    return (await this.request(account, '/' + encodeURIComponent(id), jobResponse)).job;
  }
  async cancel(account: ClipJobAccount, id: string) {
    return (await this.request(account, '/' + encodeURIComponent(id) + '/cancel', jobResponse, {}))
      .job;
  }
}
