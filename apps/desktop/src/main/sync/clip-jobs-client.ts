import {
  VideoAnalysisQuoteSchema,
  type VideoAnalysisInput,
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
  constructor(protected readonly fetchImpl: FetchLike = fetch) {}

  protected async request<T>(
    { session, signal }: ClipJobAccount,
    path: string,
    schema: z.ZodType<T>,
    body?: object,
    method = body ? 'POST' : 'GET',
  ) {
    signal.throwIfAborted();
    const result = await requestEnvelope(
      this.fetchImpl,
      session.serverUrl.replace(/\/+$/, '') + '/v1/' + path,
      {
        method,
        redirect: 'error',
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

  estimateVideo(account: ClipJobAccount, input: VideoAnalysisInput) {
    return this.request(
      account,
      'clip-jobs/video-analysis/estimate',
      VideoAnalysisQuoteSchema,
      input,
    );
  }
  async analyzeVideo(account: ClipJobAccount, input: VideoAnalysisInput, maxCredits: number) {
    return (
      await this.request(account, 'clip-jobs/video-analysis', jobResponse, { input, maxCredits })
    ).job;
  }
  submit(account: ClipJobAccount, input: SubmitClipJob) {
    return this.request(account, 'clip-jobs', SubmitClipJobResultSchema, input);
  }
  list(account: ClipJobAccount, cursor?: string) {
    const params = new URLSearchParams({ limit: '100' });
    if (cursor) params.set('cursor', cursor);
    return this.request(account, 'clip-jobs?' + params.toString(), ListClipJobsResponseSchema);
  }
  async get(account: ClipJobAccount, id: string) {
    return (await this.request(account, 'clip-jobs/' + encodeURIComponent(id), jobResponse)).job;
  }
  async cancel(account: ClipJobAccount, id: string) {
    return (
      await this.request(
        account,
        'clip-jobs/' + encodeURIComponent(id) + '/cancel',
        jobResponse,
        {},
      )
    ).job;
  }
}
