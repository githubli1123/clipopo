import { saveCloudVideo } from './save-cloud-video.js';
import { formatChromeCaptureUserAgent } from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import {
  isAppError,
  type AppErrorCode,
  type ClaimedClipJob,
  type CleanRequest,
  type MediaAsset,
  type SiteSpec,
} from '@clipopo/shared';
import type { CapturedCookieEntry, CloudArticleCapturer } from '../browser/playwright-capturer.js';
import type { ServerRunnerClient } from '../client/server-runner-client.js';
import { resolveEgressProxy, type EgressProxyConfig } from '../egress/proxy-resolver.js';
import { archiveCloudJobMedia } from '../media/cloud-media-archiver.js';
import { VideoMaterialUnavailable } from '../media/video-material-unavailable.js';
import type { RunnerNetworkGuard } from '../security/network-guard.js';
import type { ScratchManager } from '../workspace/scratch-manager.js';

export type JobExecutionOutcome =
  | { readonly kind: 'completed'; readonly docId: string; readonly reusedSnapshot: boolean }
  | { readonly kind: 'gated'; readonly gateReason: string }
  | { readonly kind: 'failed'; readonly stage: string; readonly errorCode: AppErrorCode }
  | { readonly kind: 'lease_lost' };

export interface ExecuteClaimedJobDeps {
  readonly capturer: CloudArticleCapturer;
  readonly serverClient: ServerRunnerClient;
  readonly networkGuard: RunnerNetworkGuard;
  readonly proxyConfig: EgressProxyConfig;
  readonly scratchManager: ScratchManager;
  readonly siteSpecs: readonly SiteSpec[];
  readonly captureTimeoutMs: number;
  readonly mediaTimeoutMs: number;
  readonly leaseRenewIntervalMs: number;
  readonly logger: LoggerPort;
}

function findVerifiedMediaWorkList(claimed: ClaimedClipJob): readonly MediaAsset[] | null {
  if (claimed.mediaWorkList) {
    return claimed.mediaWorkList;
  }
  const manifestCp = claimed.checkpoints.find((cp) => cp.stepName === 'media_manifest');
  if (manifestCp && manifestCp.stepName === 'media_manifest') {
    return manifestCp.mediaManifest;
  }
  return null;
}

function toFailureDescriptor(error: unknown): {
  readonly errorCode: AppErrorCode;
  readonly message: string;
} {
  if (isAppError(error)) {
    return { errorCode: error.code, message: error.message.slice(0, 500) };
  }
  if (error instanceof Error) {
    return { errorCode: 'INTERNAL_ERROR', message: error.message.slice(0, 500) };
  }
  return { errorCode: 'INTERNAL_ERROR', message: 'Unexpected cloud runner error' };
}

export async function executeClaimedJob(
  claimed: ClaimedClipJob,
  deps: ExecuteClaimedJobDeps,
): Promise<JobExecutionOutcome> {
  const jobId = claimed.job.id;
  const leaseId = claimed.lease.leaseId;
  const jobLog = deps.logger.child({ jobId, leaseId });
  const abortController = new AbortController();
  let leaseLost = false;
  let stage: 'loading' | 'extracting' | 'archiving' | 'committing' = 'loading';

  const renewTimer = setInterval(() => {
    void deps.serverClient
      .renewLease(jobId, leaseId, abortController.signal)
      .catch((err: unknown) => {
        if (isAppError(err) && (err.code === 'CONFLICT' || err.code === 'NOT_FOUND')) {
          leaseLost = true;
          jobLog.warn('lease lost during job execution; aborting', { code: err.code });
          abortController.abort();
        } else {
          jobLog.warn('lease renewal attempt failed', { error: err });
        }
      });
  }, deps.leaseRenewIntervalMs);
  renewTimer.unref();

  const scratch = await deps.scratchManager.acquire(jobId, leaseId);

  try {
    const video = claimed.job.pool === 'video';
    const longConfirmed = claimed.checkpoints.some(
      (cp) => cp.jobId === jobId && cp.stepName === 'video_request' && cp.longConfirmed,
    );
    const existingWorkList = video
      ? claimed.checkpoints.some((cp) => cp.jobId === jobId && cp.stepName === 'video_capture')
        ? []
        : null
      : findVerifiedMediaWorkList(claimed);
    let mediaWorkList: readonly MediaAsset[];
    let refererUrl = claimed.job.canonicalUrl;
    let cookies: readonly CapturedCookieEntry[] = [];
    let userAgent = formatChromeCaptureUserAgent('');
    let proxy = resolveEgressProxy(claimed.egress, deps.proxyConfig).proxy;
    let reusedSnapshot = false;

    if (existingWorkList) {
      reusedSnapshot = true;
      mediaWorkList = existingWorkList;
      jobLog.info('resuming job from verified checkpoint', {
        mediaCount: mediaWorkList.length,
      });
    } else {
      stage = 'loading';
      const submitSnapshot = (request: CleanRequest) => {
        stage = 'extracting';
        return deps.serverClient.submitSnapshot(jobId, leaseId, request, abortController.signal);
      };
      const captureRes = await deps.capturer.capture({
        url: claimed.job.url,
        video: video ? { longConfirmed } : undefined,
        submitPost: video ? undefined : submitSnapshot,
        egress: claimed.egress,
        siteSpecs: deps.siteSpecs,
        timeoutMs: deps.captureTimeoutMs,
        signal: abortController.signal,
      });

      if (captureRes.kind === 'gated') {
        await deps.serverClient.reportGate({
          jobId,
          leaseId,
          gateReason: captureRes.gateReason,
          title: captureRes.title,
          finalUrl: captureRes.finalUrl,
          message: captureRes.message,
          signal: abortController.signal,
        });
        await deps.scratchManager.complete(scratch);
        return { kind: 'gated', gateReason: captureRes.gateReason };
      }

      stage = 'extracting';
      refererUrl = captureRes.finalUrl;
      cookies = captureRes.cookies;
      proxy = captureRes.proxy;
      userAgent = captureRes.userAgent;

      const snapshotRes = video
        ? undefined
        : (captureRes.snapshot ?? (await submitSnapshot(captureRes.cleanRequest)));
      if (snapshotRes?.outcome === 'failed') {
        await deps.scratchManager.fail(scratch, {
          stage: 'extracting',
          reason: snapshotRes.message,
        });
        return { kind: 'failed', stage: 'extracting', errorCode: 'INTERNAL_ERROR' };
      }
      if (!snapshotRes || snapshotRes.job.pool === 'video') {
        stage = 'archiving';
        const paused = await saveCloudVideo(
          deps,
          claimed,
          captureRes,
          longConfirmed,
          abortController.signal,
        );
        if (paused) {
          await deps.scratchManager.complete(scratch);
          return { kind: 'gated', gateReason: 'long_video' };
        }
        mediaWorkList = [];
      } else {
        mediaWorkList = snapshotRes.mediaWorkList;
      }
    }

    stage = 'archiving';
    const mediaUpdates = await archiveCloudJobMedia({
      jobId,
      leaseId,
      mediaWorkList,
      refererUrl,
      cookies,
      proxy,
      userAgent,
      timeoutMs: deps.mediaTimeoutMs,
      networkGuard: deps.networkGuard,
      serverClient: deps.serverClient,
      logger: jobLog,
      signal: abortController.signal,
    });

    stage = 'committing';
    const completedJob = await deps.serverClient.completeJob(
      jobId,
      leaseId,
      mediaUpdates,
      abortController.signal,
    );
    if (completedJob.status === 'failed') {
      const failedStage = completedJob.failedStage ?? stage;
      await deps.scratchManager.fail(scratch, {
        stage: failedStage,
        reason: completedJob.errorMessage ?? completedJob.errorCode,
      });
      return { kind: 'failed', stage: failedStage, errorCode: completedJob.errorCode };
    }
    if (completedJob.status !== 'completed')
      throw new Error('Unexpected completion status: ' + completedJob.status);
    await deps.scratchManager.complete(scratch);
    const docId = completedJob.docId;
    jobLog.info('cloud job completed', {
      docId,
      reusedSnapshot,
      mediaUpdates: mediaUpdates.length,
    });
    return { kind: 'completed', docId, reusedSnapshot };
  } catch (error: unknown) {
    if (leaseLost || (isAppError(error) && error.code === 'CONFLICT')) {
      await deps.scratchManager.complete(scratch);
      return { kind: 'lease_lost' };
    }
    if (error instanceof VideoMaterialUnavailable) stage = 'extracting';
    const failure = toFailureDescriptor(error);
    jobLog.warn('cloud job failed', {
      stage,
      errorCode: failure.errorCode,
      message: failure.message,
    });
    await deps.serverClient
      .failJob({
        jobId,
        leaseId,
        errorCode: failure.errorCode,
        failedStage: stage,
        errorMessage: failure.message,
      })
      .catch((reportErr: unknown) => {
        jobLog.warn('failed to report job failure to server', { error: reportErr });
      });
    await deps.scratchManager.fail(scratch, { stage, reason: failure.message });
    return { kind: 'failed', stage, errorCode: failure.errorCode };
  } finally {
    clearInterval(renewTimer);
    abortController.abort();
  }
}
