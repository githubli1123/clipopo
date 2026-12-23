import { resolve } from 'node:path';
import { normalizeBilibiliVideoUrl } from '@clipopo/shared';

const TRACKING_PARAMS = new Set([
  'spm_id_from',
  'vd_source',
  'from_spmid',
  'share_source',
  'share_medium',
  'share_plat',
  'share_session_id',
  'share_tag',
  'share_times',
  'bbid',
  'ts',
  'fbclid',
  'gclid',
  'igshid',
  'si',
  'pp',
  'feature',
]);

const RECOGNIZED_PLATFORMS = new Set(['bilibili', 'youtube', 'vimeo', 'douyin', 'xiaoyuzhou']);

export function normalizeLocalPathForKey(rawPath: string): string {
  const resolved = resolve(rawPath.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function normalizeVideoUrlForKey(rawUrl: string): string {
  const trimmed = normalizeBilibiliVideoUrl(rawUrl.trim());
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }
  parsed.hash = '';
  const kept: Array<[string, string]> = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    const lower = k.toLowerCase();
    if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
      continue;
    }
    kept.push([k, v]);
  }
  kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const search = new URLSearchParams(kept).toString();
  const pathname =
    parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname;
  return `${parsed.protocol.toLowerCase()}//${parsed.hostname.toLowerCase()}${parsed.port ? `:${parsed.port}` : ''}${pathname}${search ? `?${search}` : ''}`;
}

export function buildCanonicalVideoSourceKey(
  url: string,
  platform: string,
  videoId?: string,
): string {
  const cleanId = videoId?.trim();
  if (cleanId && RECOGNIZED_PLATFORMS.has(platform)) {
    if (platform === 'bilibili') {
      try {
        const page = new URL(normalizeBilibiliVideoUrl(url)).searchParams.get('p')?.trim();
        if (page && /^\d+$/.test(page) && Number(page) > 1) {
          return `bili:${cleanId}:p${page}`;
        }
      } catch {
        // Fallback to base key
      }
      return `bili:${cleanId}`;
    }
    return `${platform}:${cleanId}`;
  }
  return `url:${normalizeVideoUrlForKey(url)}`;
}
