import { extractHttpUrlFromInput, type MediaRole } from './clip.js';

export type VideoPreset = 'lightweight' | 'notes_only' | 'full_archive';

export interface VideoSafetyValves {
  readonly qualityCap: '720p' | '1080p' | 'best';
  readonly maxAutoArchiveBytes: number;
  readonly maxAutoArchiveDurationSec: number;
  readonly multiVideoAutoArchiveThreshold: number;
  readonly decorativeMaxDurationSec: number;
}

export const DEFAULT_VIDEO_SAFETY_VALVES = {
  qualityCap: '720p' as const,
  maxAutoArchiveBytes: 500 * 1024 * 1024,
  maxAutoArchiveDurationSec: 30 * 60,
  multiVideoAutoArchiveThreshold: 3,
  decorativeMaxDurationSec: 15,
};

export type ClipUrlRouteResult =
  | { readonly kind: 'article' }
  | {
      readonly kind: 'video';
      readonly platform: 'bilibili' | 'youtube' | 'vimeo' | 'douyin' | 'xiaoyuzhou';
      readonly videoId?: string;
    };

const BILIBILI_VIDEO_RE = /^\/video\/(BV[0-9A-Za-z]+|av\d+)/i;
const BILIBILI_BANGUMI_RE = /^\/bangumi\/play\/([a-z]{2}\d+)/i;
const YOUTUBE_PATH_VIDEO_RE = /^\/(?:shorts|live|embed)\/([^/?#]+)/i;
const VIMEO_ID_RE = /^\/(\d+)(?:\/|$)/;
const VIMEO_PLAYER_RE = /^\/video\/(\d+)(?:\/|$)/;
const DOUYIN_VIDEO_RE = /^\/(?:share\/)?video\/(\d+)/;
const XIAOYUZHOU_EPISODE_RE = /^\/episode\/([0-9a-f]+)/i;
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
  const match = HTTP_URL_PARTS_RE.exec(raw.trim());
  if (!match?.[1] || !match[2]) return null;
  const protocol = match[1].toLowerCase() === 'https' ? 'https:' : 'http:';
  const authority = match[2];
  const hostPort = authority.includes('@') ? (authority.split('@').pop() ?? '') : authority;
  if (!hostPort) return null;
  const hostname = hostPort.startsWith('[')
    ? hostPort.slice(0, hostPort.indexOf(']') + 1).toLowerCase()
    : (hostPort.split(':')[0] ?? '').toLowerCase();
  if (!hostname) return null;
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
  if (!search || search.length <= 1) return null;
  for (const part of search.slice(1).split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    if ((eqIdx === -1 ? part : part.slice(0, eqIdx)) !== key) continue;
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
  if (!search || search.length <= 1) return `?${encoded}`;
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

// A share link and a Live Photo post can look identical before navigation.
function xiaohongshuPost(url: string) {
  const parsed = parseHttpUrlParts(url);
  if (!parsed) return;
  const { hostname, pathname } = parsed;
  if (hostname === 'xhslink.com' && /^\/o\/[a-z0-9_-]+\/?$/i.test(pathname))
    return { short: true } as const;
  if (!/^(?:www\.)?(?:xiaohongshu|rednote)\.com$/.test(hostname)) return;
  const id = /^\/(?:explore|discovery\/item)\/([a-z0-9]+)\/?$/i.exec(pathname)?.[1];
  if (id) return { short: false, id, type: getQueryParam(parsed.search, 'type') } as const;
  return;
}

export function isXiaohongshuPostUrl(url: string): boolean {
  return !!xiaohongshuPost(url);
}

export function isXiaohongshuVideoPost(sourceUrl: string, finalUrl: string): boolean {
  const source = xiaohongshuPost(sourceUrl);
  const post = xiaohongshuPost(finalUrl);
  return !!(
    source &&
    post &&
    !post.short &&
    post.type === 'video' &&
    (source.short || (source.id === post.id && (!source.type || source.type === 'video')))
  );
}

export function classifyClipUrl(rawInput: string): ClipUrlRouteResult {
  const extracted = extractHttpUrlFromInput(rawInput);
  if (!extracted) return { kind: 'article' };
  const parsed = parseHttpUrlParts(extracted);
  if (!parsed) return { kind: 'article' };
  const { hostname: host, pathname: path } = parsed;

  if (host === 'b23.tv') return { kind: 'video', platform: 'bilibili' };
  if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) {
    if (path.startsWith('/read/') || host === 'space.bilibili.com' || host === 't.bilibili.com') {
      return { kind: 'article' };
    }
    const videoMatch = BILIBILI_VIDEO_RE.exec(path) ?? BILIBILI_BANGUMI_RE.exec(path);
    return videoMatch?.[1]
      ? { kind: 'video', platform: 'bilibili', videoId: videoMatch[1] }
      : { kind: 'article' };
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
    return ytMatch?.[1]
      ? { kind: 'video', platform: 'youtube', videoId: ytMatch[1] }
      : { kind: 'article' };
  }
  if (host === 'vimeo.com' || host === 'www.vimeo.com') {
    const m = VIMEO_ID_RE.exec(path);
    return m?.[1] ? { kind: 'video', platform: 'vimeo', videoId: m[1] } : { kind: 'article' };
  }
  if (host === 'player.vimeo.com') {
    const m = VIMEO_PLAYER_RE.exec(path);
    return m?.[1] ? { kind: 'video', platform: 'vimeo', videoId: m[1] } : { kind: 'article' };
  }
  if (host === 'v.douyin.com') return { kind: 'video', platform: 'douyin' };
  if (
    host === 'douyin.com' ||
    host === 'www.douyin.com' ||
    host === 'iesdouyin.com' ||
    host === 'www.iesdouyin.com'
  ) {
    const m = DOUYIN_VIDEO_RE.exec(path);
    return m?.[1] ? { kind: 'video', platform: 'douyin', videoId: m[1] } : { kind: 'article' };
  }
  if (host === 'xiaoyuzhoufm.com' || host === 'www.xiaoyuzhoufm.com') {
    const m = XIAOYUZHOU_EPISODE_RE.exec(path);
    return m?.[1] ? { kind: 'video', platform: 'xiaoyuzhou', videoId: m[1] } : { kind: 'article' };
  }
  return { kind: 'article' };
}

export function normalizeBilibiliVideoUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const parsed = parseHttpUrlParts(trimmed);
  if (!parsed) return trimmed;
  if (parsed.hostname !== 'bilibili.com' && !parsed.hostname.endsWith('.bilibili.com')) {
    return trimmed;
  }
  const match = BILIBILI_VIDEO_RE.exec(parsed.pathname);
  if (!match?.[1]) return trimmed;
  const page = getQueryParam(parsed.search, 'p')?.trim();
  const validPage = page && /^\d+$/.test(page) && Number(page) > 1 ? `?p=${page}` : '';
  return `https://www.bilibili.com/video/${match[1]}${validPage}`;
}

export function formatVideoTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hours > 0 ? `${String(hours).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatVideoTimestampLink(seconds: number): string {
  const sec = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `[${formatVideoTimestamp(sec)}](#t=${String(sec)})`;
}

export function parseVideoTimestampHash(href: string | undefined): number | null {
  if (!href) return null;
  const match = TIMESTAMP_HASH_RE.exec(href.trim());
  if (!match?.[1]) return null;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function buildPlatformTimestampUrl(sourceUrl: string, seconds: number): string | null {
  const parsed = parseHttpUrlParts(sourceUrl);
  if (!parsed) return null;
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
