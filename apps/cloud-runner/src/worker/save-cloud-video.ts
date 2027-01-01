import { createHash } from 'node:crypto';
import { VideoCaptureSchema, throwAppError, type ClaimedClipJob } from '@clipopo/shared';
import type { CloudCaptureOutcome } from '../browser/playwright-capturer.js';
import { archiveCloudJobMedia } from '../media/cloud-media-archiver.js';
import { VideoMaterialUnavailable } from '../media/video-material-unavailable.js';
import type { ExecuteClaimedJobDeps } from './job-executor.js';

export async function saveCloudVideo(
  deps: ExecuteClaimedJobDeps,
  { job, lease }: ClaimedClipJob,
  captured: Extract<CloudCaptureOutcome, { kind: 'captured' }>,
  longConfirmed: boolean,
  signal: AbortSignal,
) {
  const { serverClient } = deps;
  const timeline = captured.video;
  if (!timeline) throw new VideoMaterialUnavailable();
  const { durationSec, segments, file, poster } = timeline;
  const jobId = job.id,
    leaseId = lease.leaseId;
  if (!longConfirmed && durationSec && durationSec > 7200) {
    await serverClient.saveVideo(lease, { stepName: 'video_duration', jobId, durationSec }, signal);
    return true;
  }
  const needsFile = !segments.length && !timeline.frames.length;
  if (needsFile && !file) throw VideoMaterialUnavailable.withoutTimeline();
  const frames = [];
  for (const { startSec, bytes } of timeline.frames) {
    signal.throwIfAborted();
    const hash = createHash('sha256').update(bytes).digest('hex');
    await serverClient.uploadBlob({ jobId, leaseId, hash, bytes, mimeType: 'image/jpeg', signal });
    frames.push({ hash, startSec });
  }
  const [patch] = await archiveCloudJobMedia({
    jobId,
    leaseId,
    standaloneFile: needsFile ? 'required' : 'optional',
    mediaWorkList:
      file || poster
        ? [
            {
              id: 'v1',
              kind: file ? 'video' : 'embed',
              sourceUrl: file ?? job.url,
              posterUrl: poster,
              status: 'remote_only',
              role: 'content',
            },
          ]
        : [],
    refererUrl: captured.finalUrl,
    cookies: captured.cookies,
    proxy: captured.proxy,
    userAgent: captured.userAgent,
    timeoutMs: deps.mediaTimeoutMs,
    networkGuard: deps.networkGuard,
    serverClient,
    logger: deps.logger,
    signal,
  });
  if (needsFile && !patch?.blobHash) throw VideoMaterialUnavailable.withoutTimeline();
  const checkpoint = VideoCaptureSchema.safeParse({
    jobId,
    stepName: 'video_capture',
    url: job.url,
    title: (captured.cleanRequest.metaHints?.title?.trim() || new URL(job.url).hostname).slice(
      0,
      500,
    ),
    durationSec,
    segments,
    frames,
    blobHash: patch?.blobHash ?? null,
    posterBlobHash: patch?.posterBlobHash ?? null,
  });
  if (!checkpoint.success) throwAppError('INVALID_INPUT', '采集的视频或时间轴格式无效。');
  await serverClient.saveVideo(lease, checkpoint.data, signal);
  return false;
}
