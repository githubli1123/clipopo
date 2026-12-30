const URL_DISPLAY_RE = /^https?:\/\/([^/?#]+)([^?#]*)/i;

export function buildClipTaskDisplayTitle(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const match = URL_DISPLAY_RE.exec(trimmed);
  const combined = match?.[1]
    ? `${match[1].replace(/^www\./i, '')}${(match[2] ?? '').replace(/\/+$/, '')}`
    : trimmed;
  return combined.length > 48 ? `${combined.slice(0, 47)}…` : combined;
}
