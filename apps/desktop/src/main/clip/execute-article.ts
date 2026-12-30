import {
  CleanRequestSchema,
  isAppError,
  throwAppError,
  type ClaimedClipJob,
  type VideoClipSettings,
} from '@clipopo/shared';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { ClipJobAccount } from '../sync/clip-jobs-client.js';
import { mediaChanges, prepareDocumentAssets } from '../sync/document-assets.js';
import type { RunnerClient } from '../sync/runner-client.js';
import type { PageCapturer } from './electron-capturer.js';
import { archiveMediaAssets, type FetchAsset } from './media-archiver.js';
import type { RunnerFailures } from './runner-failures.js';
import { VerificationRequired } from './verification-required.js';

export interface ArticleDeps {
  client: RunnerClient;
  cas: CasBlobStore;
  capturer: PageCapturer;
  fetchAsset: FetchAsset;
  settings: () => VideoClipSettings;
  failures: RunnerFailures;
}
export async function executeArticle(
  { client, capturer, cas, fetchAsset, settings, failures }: ArticleDeps,
  account: ClipJobAccount,
  claimed: ClaimedClipJob,
) {
  const { lease, job } = claimed;
  const { signal } = account;
  let stage = 'loading';
  try {
    signal.throwIfAborted();
    const checkpoint = claimed.checkpoints.find((cp) => cp.stepName === 'media_manifest');
    let work =
      claimed.mediaWorkList ??
      (checkpoint?.jobId === job.id ? checkpoint.mediaManifest : undefined);
    let referer = job.canonicalUrl;
    if (!work) {
      const page = await capturer.capture(job.url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
        onProgress: (event) => {
          if (event.stage === 'extracting') stage = 'extracting';
        },
      });
      signal.throwIfAborted();
      stage = 'cleaning';
      referer = page.finalUrl;
      const parsed = CleanRequestSchema.safeParse({
        ...page,
        url: referer,
        captureProfile: page.captureProfile ?? 'desktop',
        capturedAt: new Date().toISOString(),
      });
      if (!parsed.success) throwAppError('INVALID_INPUT', '页面快照过大或不符合提交格式。');
      const response = await client.snapshot(account, lease, parsed.data);
      if (response.outcome === 'failed') {
        await failures.record(
          stage,
          response.job.status === 'failed' ? response.job.errorCode : 'INTERNAL_ERROR',
        );
        return;
      }
      work = response.mediaWorkList;
    }
    stage = 'archiving';
    const { manifest, mappings } = await archiveMediaAssets(
      work,
      fetchAsset,
      referer,
      settings(),
      signal,
    );
    const prepared = await prepareDocumentAssets(
      client.blobs(account, lease),
      cas,
      account,
      manifest,
      '',
    );
    const patches = prepared.manifest.map((item, i) => mediaChanges(work[i]!, item));
    stage = 'committing';
    const result = await client.complete(account, lease, patches);
    if (result.status === 'failed') {
      await failures.record(stage, result.errorCode);
      return;
    }
    if (result.status !== 'completed') throwAppError('CONFLICT', '当前任务尚未完成。');
    return { docId: result.docId, mappings: [...mappings, ...prepared.mappings] };
  } catch (error) {
    if (signal.aborted || (isAppError(error) && error.code === 'CONFLICT')) return;
    if (error instanceof VerificationRequired) {
      await client.gate(account, lease, {
        gateReason: error.gateReason,
        title: error.title.trim().slice(0, 500) || new URL(job.url).hostname,
      });
      return;
    }
    const errorCode = isAppError(error) ? error.code : 'INTERNAL_ERROR';
    const errorMessage = error instanceof Error ? error.message.trim().slice(0, 500) : undefined;
    await failures.record(stage, errorCode);
    await client.fail(account, lease, {
      failedStage: stage,
      errorCode,
      errorMessage: errorMessage || '电脑未能完成采集。',
    });
    return;
  }
}
