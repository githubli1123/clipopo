import { extractHttpUrlFromInput } from './clip.js';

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
