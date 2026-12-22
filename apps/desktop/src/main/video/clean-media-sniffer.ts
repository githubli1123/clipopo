export type CleanMediaKind = 'manifest' | 'mp4' | 'audio';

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
const AUDIO_EXT_RE = /\.(?:m4a|mp3|aac|ogg)(?:\?|$)/i;
const VIDEO_CDN_RE =
  /(?:douyinvod\.com|zjcdn\.com|bytecdn\.cn|xhscdn\.com\/[^?#]*sns-video|bilivideo\.com\/[^?#]*\.mp4)/i;
const HTML_MEDIA_URL_RE =
  /https?:\/\/[^"'\s\\<>()]+?\.(?:mp4|m3u8|mpd|m4a|mp3)(?:\?[^"'\s\\<>()]*)?/gi;

export function isCleanMediaCandidateUrl(rawUrl: string): CleanMediaCandidate | null {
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
  if (MANIFEST_EXT_RE.test(lowerFull)) {
    return { kind: 'manifest', url: trimmed };
  }
  if (MP4_EXT_RE.test(lowerFull) || VIDEO_CDN_RE.test(trimmed)) {
    return { kind: 'mp4', url: trimmed };
  }
  if (AUDIO_EXT_RE.test(lowerFull)) {
    return { kind: 'audio', url: trimmed };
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
    .replace(/\\\//g, '/');

  const matches = unescaped.match(HTML_MEDIA_URL_RE) ?? [];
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
    if (results.length >= 12) break;
  }
  return results;
}

export function pickBestCleanMedia(candidates: readonly CleanMediaCandidate[]): {
  readonly video?: CleanMediaCandidate;
  readonly audio?: CleanMediaCandidate;
} {
  const mp4 = candidates.find((c) => c.kind === 'mp4');
  const manifest = candidates.find((c) => c.kind === 'manifest');
  const audio = candidates.find((c) => c.kind === 'audio');
  const video = mp4 ?? manifest;
  return {
    ...(video ? { video } : {}),
    ...(audio ? { audio } : {}),
  };
}
