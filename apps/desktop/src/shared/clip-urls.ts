import { classifyClipUrl, isXiaohongshuPostUrl, type CloudDocument } from '@clipopo/shared';

const URL_DISPLAY_RE = /^https?:\/\/([^/?#]+)([^?#]*)/i;

export function isServerVideoNote(doc: Pick<CloudDocument, 'kind' | 'sourceUrl' | 'clipRule'>) {
  if (doc.kind !== 'video_note' || !doc.sourceUrl) return false;
  return (
    classifyClipUrl(doc.sourceUrl).kind === 'video' ||
    (doc.clipRule === 'video:xiaohongshu' && isXiaohongshuPostUrl(doc.sourceUrl))
  );
}

export function buildClipTaskDisplayTitle(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const match = URL_DISPLAY_RE.exec(trimmed);
  const combined = match?.[1]
    ? `${match[1].replace(/^www\./i, '')}${(match[2] ?? '').replace(/\/+$/, '')}`
    : trimmed;
  return combined.length > 48 ? `${combined.slice(0, 47)}…` : combined;
}
