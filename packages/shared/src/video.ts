import { z } from 'zod';
import { extractHttpUrlFromInput, type MediaRole } from './clip.js';

export const VideoPlatformSchema = z.enum([
  'local',
  'bilibili',
  'youtube',
  'vimeo',
  'douyin',
  'xiaohongshu',
  'generic',
]);

export type VideoPlatform = z.infer<typeof VideoPlatformSchema>;

export const VideoPresetSchema = z.enum(['lightweight', 'notes_only', 'full_archive']);

export type VideoPreset = z.infer<typeof VideoPresetSchema>;

export const VideoQualityCapSchema = z.enum(['720p', '1080p', 'best']);

export type VideoQualityCap = z.infer<typeof VideoQualityCapSchema>;

export const VideoNoteStyleSchema = z.enum(['concise', 'detailed', 'timeline']);

export type VideoNoteStyle = z.infer<typeof VideoNoteStyleSchema>;

export const VideoTranscriptSourceSchema = z.enum(['platform_subtitle', 'asr', 'none']);

export type VideoTranscriptSource = z.infer<typeof VideoTranscriptSourceSchema>;

export const VideoTranscriptSegmentSchema = z.object({
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  text: z.string().min(1),
});

export type VideoTranscriptSegment = z.infer<typeof VideoTranscriptSegmentSchema>;

export const DEFAULT_VIDEO_SAFETY_VALVES = {
  qualityCap: '1080p' as const,
  maxAutoArchiveBytes: 500 * 1024 * 1024,
  maxAutoArchiveDurationSec: 30 * 60,
  multiVideoAutoArchiveThreshold: 3,
  decorativeMaxDurationSec: 15,
};

export const VideoSafetyValvesSchema = z.object({
  qualityCap: VideoQualityCapSchema.default(DEFAULT_VIDEO_SAFETY_VALVES.qualityCap),
  maxAutoArchiveBytes: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_VIDEO_SAFETY_VALVES.maxAutoArchiveBytes),
  maxAutoArchiveDurationSec: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_VIDEO_SAFETY_VALVES.maxAutoArchiveDurationSec),
  multiVideoAutoArchiveThreshold: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_VIDEO_SAFETY_VALVES.multiVideoAutoArchiveThreshold),
  decorativeMaxDurationSec: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_VIDEO_SAFETY_VALVES.decorativeMaxDurationSec),
});

export type VideoSafetyValves = z.infer<typeof VideoSafetyValvesSchema>;

export const VideoClipSettingsSchema = z.object({
  preset: VideoPresetSchema.default('lightweight'),
  noteStyle: VideoNoteStyleSchema.default('concise'),
  safetyValves: VideoSafetyValvesSchema.default(() => ({ ...DEFAULT_VIDEO_SAFETY_VALVES })),
});

export type VideoClipSettings = z.infer<typeof VideoClipSettingsSchema>;

export const ExternalToolNameSchema = z.enum(['ffmpeg', 'ffprobe', 'yt-dlp', 'js-runtime']);

export type ExternalToolName = z.infer<typeof ExternalToolNameSchema>;

export const ToolchainSourceSchema = z.enum([
  'override',
  'user_data',
  'bundled',
  'path',
  'missing',
]);

export type ToolchainSource = z.infer<typeof ToolchainSourceSchema>;

export const ToolProbeStatusSchema = z.object({
  tool: ExternalToolNameSchema,
  ready: z.boolean(),
  source: ToolchainSourceSchema,
  path: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
});

export type ToolProbeStatus = z.infer<typeof ToolProbeStatusSchema>;

export const ToolchainStatusSchema = z.object({
  ffmpeg: ToolProbeStatusSchema,
  ffprobe: ToolProbeStatusSchema,
  ytdlp: ToolProbeStatusSchema,
  jsRuntime: ToolProbeStatusSchema,
});

export type ToolchainStatus = z.infer<typeof ToolchainStatusSchema>;

export type ClipUrlRouteResult =
  | { readonly kind: 'article' }
  | {
      readonly kind: 'video';
      readonly platform: 'bilibili' | 'youtube' | 'vimeo' | 'douyin';
      readonly videoId?: string;
    };

const BILIBILI_VIDEO_RE = /^\/video\/(BV[0-9A-Za-z]+|av\d+)/i;
const BILIBILI_BANGUMI_RE = /^\/bangumi\/play\/([a-z]{2}\d+)/i;
const YOUTUBE_PATH_VIDEO_RE = /^\/(?:shorts|live|embed)\/([^/?#]+)/i;
const VIMEO_ID_RE = /^\/(\d+)(?:\/|$)/;
const VIMEO_PLAYER_RE = /^\/video\/(\d+)(?:\/|$)/;
const DOUYIN_VIDEO_RE = /^\/(?:share\/)?video\/(\d+)/;
const TIMESTAMP_HASH_RE = /#t=(\d+(?:\.\d+)?)$/i;

const HTTP_URL_PARTS_RE = /^(https?):\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;

interface ParsedHttpUrl {
  readonly protocol: 'http:' | 'https:';
  readonly authority: string;
  readonly hostname: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

function parseHttpUrlParts(raw: string): ParsedHttpUrl | null {
  const trimmed = raw.trim();
  const match = HTTP_URL_PARTS_RE.exec(trimmed);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  const protocol = match[1].toLowerCase() === 'https' ? 'https:' : 'http:';
  const authority = match[2];
  const hostPort = authority.includes('@') ? (authority.split('@').pop() ?? '') : authority;
  if (!hostPort) {
    return null;
  }
  const hostname = hostPort.startsWith('[')
    ? hostPort.slice(0, hostPort.indexOf(']') + 1).toLowerCase()
    : (hostPort.split(':')[0] ?? '').toLowerCase();
  if (!hostname) {
    return null;
  }
  return {
    protocol,
    authority,
    hostname,
    pathname: match[3] || '/',
    search: match[4] || '',
    hash: match[5] || '',
  };
}

function getQueryParam(search: string, key: string): string | null {
  if (!search || search.length <= 1) {
    return null;
  }
  for (const part of search.slice(1).split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
    if (rawKey !== key) continue;
    const rawVal = eqIdx === -1 ? '' : part.slice(eqIdx + 1);
    try {
      return decodeURIComponent(rawVal.replace(/\+/g, ' '));
    } catch {
      return rawVal;
    }
  }
  return null;
}

function upsertQueryParam(search: string, key: string, value: string): string {
  const encoded = `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
  if (!search || search.length <= 1) {
    return `?${encoded}`;
  }
  const parts = search
    .slice(1)
    .split('&')
    .filter((p) => p.length > 0 && p.split('=')[0] !== key);
  parts.push(encoded);
  return `?${parts.join('&')}`;
}

function formatParsedUrl(parts: ParsedHttpUrl, overrides?: Partial<ParsedHttpUrl>): string {
  const p = overrides ? { ...parts, ...overrides } : parts;
  return `${p.protocol}//${p.authority}${p.pathname}${p.search}${p.hash}`;
}

export function classifyClipUrl(rawInput: string): ClipUrlRouteResult {
  const extracted = extractHttpUrlFromInput(rawInput);
  if (!extracted) {
    return { kind: 'article' };
  }

  const parsed = parseHttpUrlParts(extracted);
  if (!parsed) {
    return { kind: 'article' };
  }

  const host = parsed.hostname;
  const path = parsed.pathname;

  if (host === 'b23.tv') {
    return { kind: 'video', platform: 'bilibili' };
  }
  if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) {
    if (path.startsWith('/read/') || host === 'space.bilibili.com' || host === 't.bilibili.com') {
      return { kind: 'article' };
    }
    const videoMatch = BILIBILI_VIDEO_RE.exec(path) ?? BILIBILI_BANGUMI_RE.exec(path);
    if (videoMatch?.[1]) {
      return { kind: 'video', platform: 'bilibili', videoId: videoMatch[1] };
    }
    return { kind: 'article' };
  }

  if (host === 'youtu.be') {
    const firstSeg = path.split('/').filter(Boolean)[0];
    return firstSeg
      ? { kind: 'video', platform: 'youtube', videoId: firstSeg }
      : { kind: 'article' };
  }
  if (
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com'
  ) {
    if (path === '/watch') {
      const videoId = getQueryParam(parsed.search, 'v')?.trim();
      return videoId ? { kind: 'video', platform: 'youtube', videoId } : { kind: 'article' };
    }
    const ytMatch = YOUTUBE_PATH_VIDEO_RE.exec(path);
    if (ytMatch?.[1]) {
      return { kind: 'video', platform: 'youtube', videoId: ytMatch[1] };
    }
    return { kind: 'article' };
  }

  if (host === 'vimeo.com' || host === 'www.vimeo.com') {
    const vimeoMatch = VIMEO_ID_RE.exec(path);
    return vimeoMatch?.[1]
      ? { kind: 'video', platform: 'vimeo', videoId: vimeoMatch[1] }
      : { kind: 'article' };
  }
  if (host === 'player.vimeo.com') {
    const playerMatch = VIMEO_PLAYER_RE.exec(path);
    return playerMatch?.[1]
      ? { kind: 'video', platform: 'vimeo', videoId: playerMatch[1] }
      : { kind: 'article' };
  }

  if (host === 'v.douyin.com') {
    return { kind: 'video', platform: 'douyin' };
  }
  if (
    host === 'douyin.com' ||
    host === 'www.douyin.com' ||
    host === 'iesdouyin.com' ||
    host === 'www.iesdouyin.com'
  ) {
    const dyMatch = DOUYIN_VIDEO_RE.exec(path);
    return dyMatch?.[1]
      ? { kind: 'video', platform: 'douyin', videoId: dyMatch[1] }
      : { kind: 'article' };
  }

  return { kind: 'article' };
}

export function formatVideoTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '00:00';
  }
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatVideoTimestampLink(seconds: number): string {
  const sec = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `[${formatVideoTimestamp(sec)}](#t=${String(sec)})`;
}

export function parseVideoTimestampHash(href: string | undefined): number | null {
  if (!href) {
    return null;
  }
  const match = TIMESTAMP_HASH_RE.exec(href.trim());
  if (!match?.[1]) {
    return null;
  }
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function buildPlatformTimestampUrl(sourceUrl: string, seconds: number): string | null {
  const parsed = parseHttpUrlParts(sourceUrl);
  if (!parsed) {
    return null;
  }
  const sec = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const host = parsed.hostname;
  if (
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtu.be' ||
    host === 'bilibili.com' ||
    host.endsWith('.bilibili.com')
  ) {
    return formatParsedUrl(parsed, { search: upsertQueryParam(parsed.search, 't', String(sec)) });
  }
  if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) {
    return formatParsedUrl(parsed, { hash: `#t=${String(sec)}s` });
  }
  return formatParsedUrl(parsed);
}

export interface VideoAutoArchiveInput {
  readonly preset: VideoPreset;
  readonly role?: MediaRole;
  readonly contentVideoCountInPage: number;
  readonly estimatedBytes?: number;
  readonly durationSec?: number;
  readonly valves?: VideoSafetyValves;
}

export type VideoAutoArchiveAction =
  'skip_decorative' | 'metadata_only' | 'download_and_discard' | 'archive' | 'needs_confirm';

export interface VideoAutoArchiveDecision {
  readonly action: VideoAutoArchiveAction;
  readonly reason?:
    | 'decorative'
    | 'preset_lightweight'
    | 'multi_video_page'
    | 'exceeds_size_limit'
    | 'exceeds_duration_limit';
}

export function evaluateVideoAutoArchive(input: VideoAutoArchiveInput): VideoAutoArchiveDecision {
  if (input.role === 'decorative') {
    return { action: 'skip_decorative', reason: 'decorative' };
  }
  const valves = input.valves ?? DEFAULT_VIDEO_SAFETY_VALVES;
  switch (input.preset) {
    case 'lightweight':
      return { action: 'metadata_only', reason: 'preset_lightweight' };
    case 'notes_only':
      return { action: 'download_and_discard' };
    case 'full_archive': {
      if (input.contentVideoCountInPage >= valves.multiVideoAutoArchiveThreshold) {
        return { action: 'needs_confirm', reason: 'multi_video_page' };
      }
      if (input.estimatedBytes !== undefined && input.estimatedBytes > valves.maxAutoArchiveBytes) {
        return { action: 'needs_confirm', reason: 'exceeds_size_limit' };
      }
      if (input.durationSec !== undefined && input.durationSec > valves.maxAutoArchiveDurationSec) {
        return { action: 'needs_confirm', reason: 'exceeds_duration_limit' };
      }
      return { action: 'archive' };
    }
  }
}
