import type { MediaAsset, VideoSafetyValves } from '@clipopo/shared';
import type { ResolvedVideoSource } from './resolvers/registry.js';

export function isWithinNotesOnlyValves(
  meta: Pick<ResolvedVideoSource, 'filesizeApprox' | 'durationSec'>,
  valves: VideoSafetyValves,
): boolean {
  return (
    (meta.filesizeApprox === undefined || meta.filesizeApprox <= valves.maxAutoArchiveBytes) &&
    (meta.durationSec === undefined || meta.durationSec <= valves.maxAutoArchiveDurationSec)
  );
}

export function buildClippedVideoAsset(params: {
  readonly meta: ResolvedVideoSource;
  readonly platform: string;
  readonly effectiveUrl: string;
  readonly tempMediaPath: string | null;
  readonly effectiveDurationSec?: number;
  readonly effectiveWidth?: number;
  readonly effectiveHeight?: number;
  readonly archiveState: MediaAsset['archiveState'];
  readonly mediaBlobHash: string | null;
  readonly posterBlobHash: string | null;
}): MediaAsset {
  const { meta } = params;
  const mimeType = meta.isAudioOnly
    ? params.tempMediaPath?.endsWith('.m4a')
      ? 'audio/mp4'
      : 'audio/mpeg'
    : 'video/mp4';
  return {
    id: 'v1',
    kind: meta.isAudioOnly ? 'audio' : 'video',
    provider: params.platform,
    sourceUrl: meta.webpageUrl ?? params.effectiveUrl,
    title: meta.title,
    mimeType,
    ...(params.effectiveDurationSec !== undefined
      ? { durationSec: params.effectiveDurationSec }
      : {}),
    ...(params.effectiveWidth !== undefined ? { width: params.effectiveWidth } : {}),
    ...(params.effectiveHeight !== undefined ? { height: params.effectiveHeight } : {}),
    ...(meta.thumbnailUrl ? { posterUrl: meta.thumbnailUrl } : {}),
    role: 'content',
    archiveState: params.archiveState,
    blobHash: params.mediaBlobHash,
    posterBlobHash: params.posterBlobHash,
    status: params.mediaBlobHash ? 'local' : 'remote_only',
  };
}
