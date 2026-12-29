import type { ClipJobEgress, EgressMode } from '@clipopo/shared';

const TRACKING_PARAMS = new Set([
  'spm',
  'spm_id_from',
  'vd_source',
  'fbclid',
  'gclid',
  'igshid',
  'from_spmid',
  'share_source',
  'share_medium',
]);

export interface StoredEgressPolicy {
  readonly id: string;
  readonly hostPattern: string;
  readonly pool: 'article' | 'video';
  readonly mode: EgressMode;
  readonly proxyGroup: string | null;
  readonly enabled: boolean;
}

export function canonicalizeClipUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  parsed.hash = '';
  if (
    (parsed.protocol === 'http:' && parsed.port === '80') ||
    (parsed.protocol === 'https:' && parsed.port === '443')
  ) {
    parsed.port = '';
  }

  const kept: Array<[string, string]> = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
      continue;
    }
    kept.push([key, value]);
  }
  kept.sort(([aKey, aVal], [bKey, bVal]) =>
    aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
  );

  parsed.search = '';
  for (const [key, value] of kept) {
    parsed.searchParams.append(key, value);
  }

  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  }

  return parsed.toString();
}

function hostMatchesPattern(hostname: string, pattern: string): boolean {
  const host = hostname.toLowerCase();
  const normalized = pattern.toLowerCase().replace(/^\*\./, '').trim();
  if (!normalized) return false;
  return host === normalized || host.endsWith(`.${normalized}`);
}

export function matchEgressPolicy(
  rawUrl: string,
  pool: 'article' | 'video',
  policies: readonly StoredEgressPolicy[],
): ClipJobEgress {
  let hostname = '';
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return { mode: 'direct', proxyGroup: null };
  }

  const matched = policies
    .filter((p) => p.enabled && p.pool === pool && hostMatchesPattern(hostname, p.hostPattern))
    .sort((a, b) => b.hostPattern.length - a.hostPattern.length)[0];

  if (!matched) {
    return { mode: 'direct', proxyGroup: null };
  }
  return {
    mode: matched.mode,
    proxyGroup: matched.proxyGroup,
  };
}
