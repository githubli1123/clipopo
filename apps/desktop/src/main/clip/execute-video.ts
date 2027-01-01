import {
  isAppError,
  throwAppError,
  toAppException,
  VideoCaptureSchema,
  type ClaimedClipJob,
} from '@clipopo/shared';
import type { LocalStore } from '../db/local-store.js';
import { prepareDocumentAssets } from '../sync/document-assets.js';
import type { ClipJobAccount } from '../sync/clip-jobs-client.js';
import { VideoPlayback } from '../video/job-playback.js';
import type { RemoteVideoRunner } from '../video/remote-video-runner.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { RunnerClient } from '../sync/runner-client.js';
import { VerificationRequired } from './verification-required.js';

export type VideoCollector = RemoteVideoRunner['collectForLease'];
export interface VideoDeps {
  client: RunnerClient;
  cas: CasBlobStore;
  localStore: LocalStore;
  collectVideo: VideoCollector;
}
export async function executeVideo(
  { client, cas, collectVideo, localStore }: VideoDeps,
  account: ClipJobAccount,
  { job, lease, checkpoints, mediaWorkList }: ClaimedClipJob,
) {
  let stage = 'loading';
  const playback = new VideoPlayback(localStore, cas);
  const { signal } = account;
  try {
    signal.throwIfAborted();
    if (!checkpoints.some((cp) => cp.jobId === job.id && cp.stepName === 'video_capture')) {
      const request = checkpoints
        .filter((cp) => cp.jobId === job.id)
        .find((cp) => cp.stepName === 'video_request');
      const result = await collectVideo(
        job.id,
        job.url,
        signal,
        request?.longConfirmed ?? false,
        mediaWorkList?.[0],
      );
      signal.throwIfAborted();
      if (!result.ok) throw toAppException(result.error);
      const value = result.value;
      if ('durationSec' in value) {
        await client.checkpoint(account, lease, {
          jobId: job.id,
          stepName: 'video_duration',
          durationSec: value.durationSec,
        });
        return;
      }
      stage = 'archiving';
      const { asset, frames, segments } = value;
      const prepared = await prepareDocumentAssets(
        client.blobs(account, lease),
        cas,
        account,
        [{ ...asset, sourceUrl: job.url }],
        '',
        frames.map((f) => f.hash),
      );
      const file = prepared.manifest[0]!;
      const cp = VideoCaptureSchema.safeParse({
        jobId: job.id,
        stepName: 'video_capture',
        url: job.url,
        title: (asset.title?.trim() || new URL(job.url).hostname).slice(0, 500),
        durationSec: asset.durationSec || undefined,
        blobHash: file.blobHash ?? null,
        posterBlobHash: file.posterBlobHash ?? null,
        frames,
        segments,
      });
      if (!cp.success) throwAppError('INVALID_INPUT', '视频素材或字幕超出格式限制。');
      // The next runner may commit this checkpoint even if we lose its response.
      const mapping = prepared.mappings[0];
      if (mapping?.hash)
        playback.remember(account, job, {
          id: mapping.id,
          kind: asset.kind,
          sourceUrl: mapping.sourceUrl,
          hash: mapping.hash,
          targetDocId: job.overwriteDocId ?? job.docId,
          // A verification stub is created at version 1 before takeover.
          minVersion: (request?.overwriteVersion ?? (job.docId ? 1 : 0)) + 1,
          durationSec: cp.data.durationSec,
          posterBlobHash: cp.data.posterBlobHash,
          frameHashes: frames.map((frame) => frame.hash),
        });
      await client.checkpoint(account, lease, cp.data);
    }
    stage = 'committing';
    const done = await client.complete(account, lease, []);
    if (done.status === 'failed' || done.status === 'canceled') {
      playback.forget(account, done);
      return;
    }
    if (done.status !== 'completed') throwAppError('INVALID_INPUT', '服务端未确认视频笔记。');
    // The job feed verifies and links video originals after a successful pull, including handoffs.
    return { docId: done.docId, mappings: [] };
  } catch (error) {
    if (signal.aborted || (isAppError(error) && error.code === 'CONFLICT')) return;
    if (error instanceof VerificationRequired) {
      await client.gate(account, lease, {
        gateReason: error.gateReason,
        title: error.title.trim().slice(0, 500) || new URL(job.url).hostname,
      });
      return;
    }
    const { job: failed } = await client.fail(account, lease, {
      failedStage: stage,
      errorCode: isAppError(error) ? error.code : 'INTERNAL_ERROR',
      errorMessage: isAppError(error) ? error.message.slice(0, 500) : '电脑未能采集视频。',
    });
    if (failed.id === job.id && (failed.status === 'failed' || failed.status === 'canceled'))
      playback.forget(account, failed);
    return;
  }
}
