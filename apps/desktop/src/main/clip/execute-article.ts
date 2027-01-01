import {
  CleanRequestSchema,
  isAppError,
  throwAppError,
  type ClaimedClipJob,
  type VideoClipSettings,
} from '@clipopo/shared';
import { executeVideo, type VideoDeps } from './execute-video.js';
import type { ClipJobAccount } from '../sync/clip-jobs-client.js';
import { mediaChanges, prepareDocumentAssets } from '../sync/document-assets.js';
import type { CapturedPage, PageCapturer } from './electron-capturer.js';
import { archiveMediaAssets, type FetchAsset } from './media-archiver.js';
import type { RunnerFailures } from './runner-failures.js';
import { VerificationRequired } from './verification-required.js';

export interface ArticleDeps extends VideoDeps {
  capturer: PageCapturer;
  fetchAsset: FetchAsset;
  settings: () => VideoClipSettings;
  failures: RunnerFailures;
}
export function articleMediaWork(claimed: ClaimedClipJob) {
  const checkpoint = claimed.checkpoints.find((cp) => cp.stepName === 'media_manifest');
  return (
    claimed.mediaWorkList ??
    (checkpoint?.jobId === claimed.job.id ? checkpoint.mediaManifest : undefined)
  );
}

export async function executeArticle(
  deps: ArticleDeps,
  account: ClipJobAccount,
  claimed: ClaimedClipJob,
  verifiedPage?: CapturedPage,
) {
  const { client, capturer, cas, fetchAsset, settings, failures } = deps;
  const { lease, job } = claimed;
  const { signal } = account;
  let stage = 'loading';
  try {
    signal.throwIfAborted();
    let work = articleMediaWork(claimed);
    let referer = job.canonicalUrl;
    if (!work) {
      const page =
        verifiedPage ??
        (await capturer.capture(job.url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
          onProgress: (event) => {
            if (event.stage === 'extracting') stage = 'extracting';
          },
        }));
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
      if (response.job.pool === 'video') {
        // Keep the submitted URL, lease and checkpoints. The server selected the main video.
        return executeVideo(deps, account, {
          ...claimed,
          job: { ...job, pool: 'video' },
          mediaWorkList: work,
        });
      }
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
