import type { Page } from 'playwright-core';
import {
  VideoTranscriptSegmentSchema,
  HttpUrlSchema,
  type CaptureMediaHint,
} from '@clipopo/shared';
import { VideoMaterialUnavailable } from '../media/video-material-unavailable.js';

export interface BrowserTimeline {
  durationSec?: number;
  file?: string;
  poster?: string;
  segments: { startSec: number; endSec: number; text: string }[];
  frames: { startSec: number; bytes: Buffer }[];
}

// Limit capture to the main public player. Never persist cookies or temporary playback URLs.
export async function readVideoTimeline(
  page: Page,
  longConfirmed: boolean,
  timeoutMs = 16000,
  postMedia?: readonly CaptureMediaHint[],
): Promise<BrowserTimeline> {
  const deadline = Date.now() + Math.min(timeoutMs, 16000);
  const post = postMedia?.[0];
  if (
    postMedia &&
    (postMedia.length !== 1 || post?.kind !== 'video' || post.provider !== 'xiaohongshu')
  )
    throw new VideoMaterialUnavailable('小红书原视频信息已变更，请在电脑上重新采集。');
  if (!longConfirmed && post?.durationSec !== undefined && post.durationSec > 7200)
    return { durationSec: post.durationSec, segments: [], frames: [] };
  const players = page.locator(
    post ? '#noteContainer video, .note-container video' : 'video,audio',
  );
  const main = await players.evaluateAll((nodes) => {
    let best = -1,
      area = -1;
    nodes.forEach((node, i) => {
      const rect = node.getBoundingClientRect();
      if (rect.width * rect.height > area) {
        area = rect.width * rect.height;
        best = i;
      }
    });
    return best;
  });
  if (main < 0) throw new VideoMaterialUnavailable();
  const player = players.nth(main);
  const info = await player.evaluate(async (node, confirmed) => {
    const media = node as HTMLMediaElement;
    if (!media.readyState) media.preload = 'metadata';
    const deadline = performance.now() + 2500;
    const waitForData = async (pending: () => boolean) => {
      while (performance.now() < deadline && !media.error && pending())
        await new Promise((resolve) => setTimeout(resolve, 100));
    };
    if (!media.textTracks.length)
      await waitForData(() => !media.readyState && !media.textTracks.length);
    const long = () => !confirmed && Number.isFinite(media.duration) && media.duration > 7200;
    const tracks = long()
      ? []
      : Array.from(media.textTracks).filter((t) => ['subtitles', 'captions'].includes(t.kind));
    const track =
      tracks.find((t) => t.mode === 'showing') ??
      tracks.find((t) => t.language.startsWith('zh')) ??
      tracks[0];
    if (track?.mode === 'disabled') track.mode = 'hidden';
    await waitForData(() => !long() && (!media.readyState || !!(track && !track.cues?.length)));
    const segments = Array.from(track?.cues ?? []).flatMap((cue) =>
      cue instanceof VTTCue && cue.text.trim()
        ? [{ startSec: cue.startTime, endSec: cue.endTime, text: cue.text.trim() }]
        : [],
    );
    return {
      duration: media.duration,
      segments,
      src: media.mediaKeys ? '' : media.currentSrc,
      poster: media instanceof HTMLVideoElement ? media.poster : '',
      visual: media instanceof HTMLVideoElement && !media.mediaKeys,
    };
  }, longConfirmed);
  const segments = VideoTranscriptSegmentSchema.array().max(50000).parse(info.segments);
  const playerDuration =
    Number.isFinite(info.duration) && info.duration > 0 ? info.duration : undefined;
  const durationSec =
    segments.reduce(
      (max, seg) => Math.max(max, seg.endSec),
      playerDuration ?? post?.durationSec ?? 0,
    ) || undefined;
  const timeline: BrowserTimeline = {
    segments,
    durationSec,
    file: HttpUrlSchema.safeParse(post && info.visual ? post.url : info.src).data,
    poster: HttpUrlSchema.safeParse(post?.posterUrl ?? info.poster).data,
    frames: [],
  };
  if (
    !playerDuration ||
    (!longConfirmed && playerDuration > 7200) ||
    !info.visual ||
    segments.length
  )
    return timeline;
  const remaining = deadline - Date.now();
  if (remaining <= 0) return timeline;
  const selection = await player.evaluate(
    collectFrames,
    {
      src: info.src,
      duration: playerDuration,
      remaining,
      longConfirmed,
    },
    { timeout: remaining },
  );
  if (!selection) {
    timeline.file = undefined;
    return timeline;
  }
  for (const { startSec, jpeg } of selection) {
    if (jpeg.length > 3000000 || !jpeg.startsWith('data:image/jpeg;base64,/9j/')) continue;
    const bytes = Buffer.from(jpeg.slice('data:image/jpeg;base64,'.length), 'base64');
    timeline.frames.push({ startSec, bytes });
  }
  return timeline;
}

// Runs inside Chromium. Capture decoded pixels, never player overlays or unverified seek positions.
async function collectFrames(
  node: Element,
  {
    src,
    duration,
    remaining,
    longConfirmed,
  }: { src: string; duration: number; remaining: number; longConfirmed: boolean },
) {
  if (!(node instanceof HTMLVideoElement)) return null;
  const end = performance.now() + remaining;
  type Frame = { startSec: number; jpeg: string };
  let protectedMedia = false;
  const onEncrypted = () => {
    protectedMedia = true;
  };
  const eligible = () =>
    !protectedMedia &&
    !node.mediaKeys &&
    node.isConnected &&
    node.currentSrc === src &&
    (longConfirmed || node.duration <= 7200) &&
    Math.abs(node.duration - duration) < 2;
  if (!eligible()) return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || !node.requestVideoFrameCallback) return [];
  const sample = async (target?: number) => {
    const budget = Math.min(end - performance.now(), target === undefined ? 2200 : 5500);
    if (budget <= 0 || !eligible() || node.error) return;
    const actual = await new Promise<number | undefined>((resolve) => {
      let ticket: number;
      const finish = (time?: number) => {
        node.cancelVideoFrameCallback(ticket);
        clearTimeout(timer);
        resolve(time);
      };
      const timer = setTimeout(() => finish(), budget);
      const read: VideoFrameRequestCallback = (_now, { mediaTime }) => {
        if (!eligible() || node.error) return finish();
        if (
          !node.seeking &&
          node.readyState >= 2 &&
          Math.abs(mediaTime - node.currentTime) < 0.5 &&
          (target === undefined || Math.abs(mediaTime - target) < 0.5)
        )
          return finish(mediaTime);
        ticket = node.requestVideoFrameCallback(read);
      };
      ticket = node.requestVideoFrameCallback(read);
      if (target !== undefined) node.currentTime = target;
      else if (node.paused) void node.play().catch(() => finish());
    });
    if (actual === undefined || !eligible() || node.videoWidth < 40 || node.videoHeight < 30)
      return;
    const scale = Math.min(1, 1280 / Math.max(node.videoWidth, node.videoHeight));
    canvas.width = Math.max(1, Math.round(node.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(node.videoHeight * scale));
    ctx.drawImage(node, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let lo = 255,
      hi = 0;
    for (let i = 0; i < pixels.length; i += 4 * 17) {
      const light = (pixels[i]! + pixels[i + 1]! + pixels[i + 2]!) / 3;
      lo = Math.min(lo, light);
      hi = Math.max(hi, light);
      if (hi - lo > 8) break;
    }
    if (hi - lo <= 8) return;
    return { startSec: target ?? Math.floor(actual), jpeg: canvas.toDataURL('image/jpeg', 0.8) };
  };
  const frames: Frame[] = [];
  function add(frame?: Frame) {
    if (
      frame &&
      frame.startSec >= 0 &&
      frame.startSec < duration &&
      !frames.some((f) => f.startSec === frame.startSec || f.jpeg === frame.jpeg)
    )
      frames.push(frame);
  }
  node.addEventListener('encrypted', onEncrypted);
  try {
    node.muted = true;
    // A streaming player may have a playable buffer but never finish a distant seek.
    const buffered = await sample();
    const seconds = new Set([0.1, 0.35, 0.65, 0.9].map((p) => Math.floor(p * duration)));
    for (const sec of seconds) {
      add(await sample(sec));
      if (
        node.seeking ||
        !eligible() ||
        performance.now() >= end ||
        (node.paused && Math.abs(node.currentTime - sec) > 1)
      )
        break;
    }
    if (frames.length < seconds.size) add(buffered);
    return eligible() ? frames.sort((a, b) => a.startSec - b.startSec) : null;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'SecurityError') return [];
    throw error;
  } finally {
    node.removeEventListener('encrypted', onEncrypted);
    node.pause();
  }
}
