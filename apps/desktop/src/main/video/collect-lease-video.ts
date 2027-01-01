import { ok, type MediaAsset, type VideoCapture } from '@clipopo/shared';
import type { RemoteVideoRuntime } from './remote-video-types.js';
import { collectVideo } from './remote-video-clipper.js';

export type LeaseVideo =
  | { durationSec: number }
  | { asset: MediaAsset; frames: VideoCapture['frames']; segments: VideoCapture['segments'] };
export function collectLeaseVideo(
  rt: RemoteVideoRuntime,
  taskId: string,
  url: string,
  signal: AbortSignal,
  longConfirmed: boolean,
  post?: MediaAsset,
) {
  return collectVideo<LeaseVideo>(
    rt,
    { taskId, url, bypassTranscriptCache: true },
    { signal },
    ({ asset, frames, segments }) => Promise.resolve(ok({ asset, frames, segments })),
    { post, durationGate: longConfirmed ? true : (durationSec) => ({ durationSec }) },
  );
}
