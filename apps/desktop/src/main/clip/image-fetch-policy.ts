import { isSafeExternalUrl } from './capturer-security.js';

export const CLIPOPO_REFERER_HEADER = 'x-clipopo-referer';
export const CLIPOPO_NO_REFERER = 'none';

export interface ImageFetchAttempt {
  readonly credentials: 'include' | 'omit';
  readonly referer: string;
}

export function buildImageFetchAttempts(refererUrl?: string): readonly ImageFetchAttempt[] {
  const safeReferer = refererUrl && isSafeExternalUrl(refererUrl) ? refererUrl : undefined;
  if (safeReferer) {
    return [
      { credentials: 'include', referer: safeReferer },
      { credentials: 'omit', referer: CLIPOPO_NO_REFERER },
      { credentials: 'omit', referer: safeReferer },
    ];
  }
  return [
    { credentials: 'omit', referer: CLIPOPO_NO_REFERER },
    { credentials: 'include', referer: CLIPOPO_NO_REFERER },
  ];
}

export function rewriteClipRefererHeaders(
  requestHeaders: Record<string, string>,
): Record<string, string> {
  let markerKey: string | undefined;
  let markerValue: string | undefined;

  for (const [key, value] of Object.entries(requestHeaders)) {
    if (key.toLowerCase() === CLIPOPO_REFERER_HEADER) {
      markerKey = key;
      markerValue = value;
      break;
    }
  }

  if (!markerKey) {
    return requestHeaders;
  }

  const updated: Record<string, string> = {};
  for (const [key, value] of Object.entries(requestHeaders)) {
    const lower = key.toLowerCase();
    if (lower === CLIPOPO_REFERER_HEADER || lower === 'referer') {
      continue;
    }
    updated[key] = value;
  }

  const normalizedValue = markerValue?.trim();
  if (normalizedValue && normalizedValue !== CLIPOPO_NO_REFERER) {
    updated['Referer'] = normalizedValue;
  }

  return updated;
}
