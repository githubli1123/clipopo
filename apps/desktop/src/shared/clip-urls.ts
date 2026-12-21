import { extractHttpUrlFromInput } from '@clipopo/shared';

const HTTP_URL_CANDIDATE_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;

export function extractHttpUrlsFromBatchInput(raw: string, maxUrls = 50): string[] {
  const seen = new Set<string>();
  const results: string[] = [];

  const pushIfValid = (candidate: string): void => {
    const normalized = extractHttpUrlFromInput(` ${candidate} `);
    if (!normalized || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    results.push(normalized);
  };

  const matches = raw.match(HTTP_URL_CANDIDATE_RE);
  if (matches) {
    for (const match of matches) {
      pushIfValid(match);
      if (results.length >= maxUrls) {
        return results;
      }
    }
  }

  if (results.length === 0) {
    pushIfValid(raw);
  }

  return results;
}

const URL_DISPLAY_RE = /^https?:\/\/([^/?#]+)([^?#]*)/i;

export function buildClipTaskDisplayTitle(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const match = URL_DISPLAY_RE.exec(trimmed);
  const combined = match?.[1]
    ? `${match[1].replace(/^www\./i, '')}${(match[2] ?? '').replace(/\/+$/, '')}`
    : trimmed;
  return combined.length > 48 ? `${combined.slice(0, 47)}…` : combined;
}
