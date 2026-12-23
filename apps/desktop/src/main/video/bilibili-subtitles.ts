import type { LoggerPort } from '@clipopo/core';
import type { VideoTranscriptSegment } from '@clipopo/shared';
import { isSafeExternalUrl } from '../clip/capturer-security.js';
import { fetchSafeExternal } from './safe-media-fetch.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';
const BVID_RE = /\/video\/(BV[0-9A-Za-z]+)/i;

export interface BilibiliSubtitleResult {
  readonly bvid: string;
  readonly cid: number;
  readonly page: number;
  readonly language: string;
  readonly segments: readonly VideoTranscriptSegment[];
}

export interface BilibiliSubtitleFetcherDeps {
  readonly logger: LoggerPort;
  readonly getCookieHeader?: (url: string) => Promise<string>;
  readonly fetchImpl?: typeof fetch;
  readonly userAgent?: string;
}

interface BilibiliApiEnvelope {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly data?: Record<string, unknown>;
}

interface SubtitleTrack {
  readonly lan: string;
  readonly aiType: number;
  readonly subtitleUrl: string;
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function parsePageNumber(url: URL): number {
  const raw = url.searchParams.get('p');
  if (!raw) return 1;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

function pickBestTrack(tracks: readonly SubtitleTrack[]): SubtitleTrack | null {
  if (tracks.length === 0) return null;
  const isZh = (t: SubtitleTrack): boolean => {
    const lan = t.lan.toLowerCase();
    return lan.startsWith('zh') || lan === 'ai-zh';
  };
  const humanZh = tracks.find((t) => isZh(t) && t.aiType === 0 && t.subtitleUrl);
  if (humanZh) return humanZh;
  const anyZh = tracks.find((t) => isZh(t) && t.subtitleUrl);
  if (anyZh) return anyZh;
  return tracks.find((t) => Boolean(t.subtitleUrl)) ?? null;
}

function normalizeSubtitleUrl(raw: string): string {
  return raw.startsWith('//') ? `https:${raw}` : raw;
}

function isAllowedHostSuffix(hostname: string, suffixes: readonly string[]): boolean {
  const lower = hostname.toLowerCase();
  return suffixes.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`));
}

function isAllowedBilibiliHost(rawUrl: string, allowCdn: boolean): boolean {
  if (!isSafeExternalUrl(rawUrl)) return false;
  try {
    const host = new URL(rawUrl).hostname;
    const suffixes = allowCdn ? ['bilibili.com', 'hdslb.com', 'biliapi.net'] : ['bilibili.com'];
    return isAllowedHostSuffix(host, suffixes);
  } catch {
    return false;
  }
}

async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const resp = await fetchImpl(url, {
    headers,
    signal: combineSignal(signal, 12_000),
  });
  if (!resp.ok) {
    return null;
  }
  return resp.json();
}

function extractCid(viewData: Record<string, unknown>, page: number): number | null {
  const pagesRaw = viewData['pages'];
  if (Array.isArray(pagesRaw) && pagesRaw.length > 0) {
    const idx = page >= 1 && page <= pagesRaw.length ? page - 1 : 0;
    const item = pagesRaw[idx] as { readonly cid?: unknown } | undefined;
    if (typeof item?.cid === 'number' && Number.isFinite(item.cid)) {
      return item.cid;
    }
  }
  const direct = viewData['cid'];
  return typeof direct === 'number' && Number.isFinite(direct) ? direct : null;
}

function extractTracks(playerData: Record<string, unknown>): SubtitleTrack[] {
  const subtitleObj = playerData['subtitle'];
  if (!subtitleObj || typeof subtitleObj !== 'object') {
    return [];
  }
  const listRaw = (subtitleObj as { readonly subtitles?: unknown }).subtitles;
  if (!Array.isArray(listRaw)) {
    return [];
  }
  const tracks: SubtitleTrack[] = [];
  for (const raw of listRaw as readonly unknown[]) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const subtitleUrl = typeof item['subtitle_url'] === 'string' ? item['subtitle_url'].trim() : '';
    if (!subtitleUrl) continue;
    tracks.push({
      lan: typeof item['lan'] === 'string' ? item['lan'] : 'zh',
      aiType: typeof item['ai_type'] === 'number' ? item['ai_type'] : 0,
      subtitleUrl: normalizeSubtitleUrl(subtitleUrl),
    });
  }
  return tracks;
}

export async function fetchBilibiliSubtitles(
  rawUrl: string,
  deps: BilibiliSubtitleFetcherDeps,
  signal?: AbortSignal,
): Promise<BilibiliSubtitleResult | null> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const userAgent = deps.userAgent ?? DEFAULT_UA;
  let targetUrl = rawUrl.trim();

  try {
    let parsed = new URL(targetUrl);
    if (parsed.hostname.toLowerCase() === 'b23.tv') {
      const resolved = await fetchSafeExternal({
        url: targetUrl,
        headers: { 'User-Agent': userAgent },
        signal: combineSignal(signal, 10_000),
        fetchImpl,
      });
      if (!resolved.ok) {
        return null;
      }
      await resolved.value.resp.body?.cancel().catch(() => undefined);
      targetUrl = resolved.value.resp.url || resolved.value.finalUrl;
      if (!isAllowedBilibiliHost(targetUrl, false)) {
        return null;
      }
      parsed = new URL(targetUrl);
    }

    const bvidMatch = BVID_RE.exec(parsed.pathname);
    const bvid = bvidMatch?.[1];
    if (!bvid) {
      return null;
    }

    const page = parsePageNumber(parsed);
    const cookie = (await deps.getCookieHeader?.('https://www.bilibili.com')) ?? '';
    const headers: Record<string, string> = {
      'User-Agent': userAgent,
      Referer: 'https://www.bilibili.com',
      ...(cookie ? { Cookie: cookie } : {}),
    };

    const viewRaw = (await fetchJson(
      fetchImpl,
      `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
      headers,
      signal,
    )) as BilibiliApiEnvelope | null;
    if (!viewRaw || viewRaw.code !== 0 || !viewRaw.data) {
      deps.logger.warn('bilibili view API unavailable', { bvid, code: viewRaw?.code });
      return null;
    }

    const cid = extractCid(viewRaw.data, page);
    if (!cid) {
      return null;
    }

    const playerRaw = (await fetchJson(
      fetchImpl,
      `https://api.bilibili.com/x/player/wbi/v2?bvid=${encodeURIComponent(bvid)}&cid=${String(cid)}`,
      headers,
      signal,
    )) as BilibiliApiEnvelope | null;
    if (!playerRaw || playerRaw.code !== 0 || !playerRaw.data) {
      deps.logger.warn('bilibili player API unavailable', { bvid, cid, code: playerRaw?.code });
      return null;
    }

    const track = pickBestTrack(extractTracks(playerRaw.data));
    if (!track) {
      return null;
    }
    if (!isAllowedBilibiliHost(track.subtitleUrl, true)) {
      deps.logger.warn('blocked untrusted bilibili subtitle url', {
        bvid,
        subtitleUrl: track.subtitleUrl,
      });
      return null;
    }

    const subtitleHeaders: Record<string, string> = isAllowedBilibiliHost(track.subtitleUrl, false)
      ? headers
      : { 'User-Agent': userAgent, Referer: 'https://www.bilibili.com' };
    const bodyRaw = (await fetchJson(fetchImpl, track.subtitleUrl, subtitleHeaders, signal)) as {
      readonly body?: readonly unknown[];
    } | null;
    const rows = Array.isArray(bodyRaw?.body) ? bodyRaw.body : [];
    const segments: VideoTranscriptSegment[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const item = row as {
        readonly from?: unknown;
        readonly to?: unknown;
        readonly content?: unknown;
      };
      const text = typeof item.content === 'string' ? item.content.trim() : '';
      if (!text) continue;
      const startSec =
        typeof item.from === 'number' && Number.isFinite(item.from) ? Math.max(0, item.from) : 0;
      const endSec =
        typeof item.to === 'number' && Number.isFinite(item.to)
          ? Math.max(startSec, item.to)
          : startSec;
      segments.push({ startSec, endSec, text });
    }

    if (segments.length === 0) {
      return null;
    }

    return { bvid, cid, page, language: track.lan, segments };
  } catch (error: unknown) {
    deps.logger.warn('bilibili subtitle fetch failed', { url: rawUrl, error });
    return null;
  }
}
