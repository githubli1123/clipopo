export type CleanMediaKind = 'manifest' | 'mp4' | 'video_only' | 'audio';

export interface CleanMediaCandidate {
  readonly kind: CleanMediaKind;
  readonly url: string;
}

const SKIP_EXT_RE = /\.(?:jpg|jpeg|png|gif|webp|avif|svg|ico|css|js|mjs|woff2?|ttf|json)(\?|$)/i;
const SKIP_HINT_RE = /(?:avatar|cover|icon|emoji|danmu|thumbnail|poster)/i;
const FRAGMENT_REJECT_RE =
  /(?:\.m4s(?:\?|$)|[?&]range=|v2\/range\/prot|[?&]bytestart=|[?&]byteend=)/i;

const MANIFEST_EXT_RE = /\.(?:m3u8|mpd)(?:\?|$)/i;
const MP4_EXT_RE = /\.mp4(?:\?|$)/i;
const AUDIO_EXT_RE = /\.(?:m4a|mp3|aac|ogg|opus)(?:\?|$)/i;
const AUDIO_HINT_RE =
  /(?:[?&]mime_type=audio(?:[a-z0-9_.-]*)?(?:&|$)|[?&](?:media_type|stream_type|type)=audio(?:&|$)|[?&]is_audio=(?:1|true)(?:&|$)|\/audio\/tos\/|\/tos-[^/?#]*-audio(?:[/?#-]|$)|[-_]audio\.(?:mp4|m4a|aac|webm)(?:\?|$))/i;
const VIDEO_ONLY_HINT_RE =
  /(?:[?&](?:is_dash|dash)=(?:1|true)(?:&|$)|[?&](?:media_type|stream_type)=video(?:&|$)|[?&]is_audio=(?:0|false)(?:&|$)|[?&]sc=video_dash(?:&|$)|\/dash\/)/i;
const DOUYIN_VOD_RE = /(?:douyinvod\.com|zjcdn\.com|bytecdn\.cn)/i;
const VIDEO_CDN_RE =
  /(?:douyinvod\.com|zjcdn\.com|bytecdn\.cn|xhscdn\.com\/[^?#]*sns-video|bilivideo\.com\/[^?#]*\.mp4)/i;
const HTML_MEDIA_URL_RE =
  /https?:\/\/[^"'\s\\<>()]+?\.(?:mp4|m3u8|mpd|m4a|mp3|aac|ogg|opus)(?:\?[^"'\s\\<>()]*)?/gi;
const HTML_DOUYIN_VOD_RE =
  /https?:\/\/[^"'\s\\<>()]*?(?:douyinvod\.com|zjcdn\.com|bytecdn\.cn)\/[^"'\s\\<>()]+/gi;

export function isDouyinVodUrl(rawUrl: string): boolean {
  return DOUYIN_VOD_RE.test(rawUrl);
}

export function isCleanMediaCandidateUrl(
  rawUrl: string,
  contentType?: string,
): CleanMediaCandidate | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    return null;
  }
  const lowerFull = `${parsed.pathname}${parsed.search}`.toLowerCase();
  if (SKIP_EXT_RE.test(lowerFull) || SKIP_HINT_RE.test(lowerFull)) {
    return null;
  }
  if (FRAGMENT_REJECT_RE.test(trimmed)) {
    return null;
  }
  const normalizedCt = (contentType?.split(';')[0] ?? '').trim().toLowerCase();
  if (
    normalizedCt.startsWith('audio/') ||
    AUDIO_EXT_RE.test(lowerFull) ||
    AUDIO_HINT_RE.test(trimmed)
  ) {
    return { kind: 'audio', url: trimmed };
  }
  if (
    MANIFEST_EXT_RE.test(lowerFull) ||
    normalizedCt.includes('mpegurl') ||
    normalizedCt.includes('dash+xml')
  ) {
    return { kind: 'manifest', url: trimmed };
  }
  if (
    MP4_EXT_RE.test(lowerFull) ||
    VIDEO_CDN_RE.test(trimmed) ||
    normalizedCt.startsWith('video/')
  ) {
    if (VIDEO_ONLY_HINT_RE.test(trimmed)) {
      return { kind: 'video_only', url: trimmed };
    }
    return { kind: 'mp4', url: trimmed };
  }
  return null;
}

export function extractCleanMediaFromHtml(html: string): CleanMediaCandidate[] {
  if (!html) {
    return [];
  }
  const unescaped = html
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&');

  const matches = [
    ...(unescaped.match(HTML_MEDIA_URL_RE) ?? []),
    ...(unescaped.match(HTML_DOUYIN_VOD_RE) ?? []),
  ];
  const seenBase = new Set<string>();
  const results: CleanMediaCandidate[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[),.;]+$/, '');
    const candidate = isCleanMediaCandidateUrl(cleaned);
    if (!candidate) continue;
    const baseKey = cleaned.split('?')[0] ?? cleaned;
    if (seenBase.has(baseKey)) continue;
    seenBase.add(baseKey);
    results.push(candidate);
    if (results.length >= 16) break;
  }
  return results;
}

export function pickBestCleanMedia(
  candidates: readonly CleanMediaCandidate[],
  options?: { readonly preferDashPairing?: boolean },
): {
  readonly video?: CleanMediaCandidate;
  readonly audio?: CleanMediaCandidate;
  readonly dashPair?: { readonly videoUrl: string; readonly audioUrl: string };
  readonly fallbackVideoUrls?: readonly string[];
} {
  const mp4 = candidates.filter((c) => c.kind === 'mp4');
  const videoOnly = candidates.filter((c) => c.kind === 'video_only');
  const manifest = candidates.find((c) => c.kind === 'manifest');
  const audio = candidates.find((c) => c.kind === 'audio');
  const video = mp4[0] ?? manifest ?? videoOnly[0];

  let dashPair: { readonly videoUrl: string; readonly audioUrl: string } | undefined;
  if (audio) {
    if (videoOnly[0]) {
      dashPair = { videoUrl: videoOnly[0].url, audioUrl: audio.url };
    } else if (mp4[0] && (options?.preferDashPairing || isDouyinVodUrl(mp4[0].url))) {
      dashPair = { videoUrl: mp4[0].url, audioUrl: audio.url };
    }
  }

  const seenFallback = new Set<string>();
  const fallbackVideoUrls: string[] = [];
  for (const item of [...mp4, ...videoOnly]) {
    if (item.url === video?.url || seenFallback.has(item.url)) continue;
    seenFallback.add(item.url);
    fallbackVideoUrls.push(item.url);
    if (fallbackVideoUrls.length >= 6) break;
  }

  return {
    ...(video ? { video } : {}),
    ...(audio ? { audio } : {}),
    ...(dashPair ? { dashPair } : {}),
    ...(fallbackVideoUrls.length > 0 ? { fallbackVideoUrls } : {}),
  };
}
