import {
  formatClipopoBlobUri,
  parseBlobUriHash,
  parseMediaRefId,
  type DocumentKind,
} from '@clipopo/shared';

export { parseMediaRefId };

export interface MarkdownHeading {
  readonly id: string;
  readonly level: number;
  readonly text: string;
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,/i;

export function isSafeHttpUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  return /^https?:\/\//i.test(rawUrl.trim());
}

export function resolveBlobImageSrc(rawSrc: string | undefined): string {
  if (!rawSrc) {
    return '';
  }
  const trimmed = rawSrc.trim();
  const hash = parseBlobUriHash(trimmed);
  if (hash) {
    return formatClipopoBlobUri(hash);
  }
  if (/^https?:\/\//i.test(trimmed) || SAFE_DATA_IMAGE_RE.test(trimmed)) {
    return trimmed;
  }
  return '';
}

export function isExternalImageSrc(src: string): boolean {
  return /^https?:\/\//i.test(src);
}

export function isLocalBlobImageSrc(src: string): boolean {
  return /^clipopo-blob:\/\//i.test(src);
}

export function buildImageRequestSrc(safeSrc: string, retryCount: number): string {
  if (retryCount <= 0 || !isLocalBlobImageSrc(safeSrc)) {
    return safeSrc;
  }
  return `${safeSrc}?retry=${String(retryCount)}`;
}

export function isSafeEditorLinkUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith('#') || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return true;
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
  if (!schemeMatch?.[1]) {
    return !trimmed.startsWith('//');
  }
  const scheme = schemeMatch[1].toLowerCase();
  return scheme === 'https' || scheme === 'http' || scheme === 'mailto';
}

export function sanitizeLinkUrl(rawUrl: string | undefined): string {
  if (!rawUrl) {
    return '';
  }
  const trimmed = rawUrl.trim();
  return isSafeEditorLinkUrl(trimmed) ? trimmed : '';
}

export function transformMarkdownUrl(
  url: string,
  key: string,
  node?: { readonly tagName?: string },
): string {
  if (key === 'src' && (!node || node.tagName === 'img')) {
    const mediaId = parseMediaRefId(url);
    if (mediaId) {
      return `media://${mediaId}`;
    }
    return resolveBlobImageSrc(url);
  }
  return sanitizeLinkUrl(url);
}

export function extractMarkdownHeadings(markdown: string): MarkdownHeading[] {
  const headings: MarkdownHeading[] = [];
  let inFence = false;
  let index = 0;

  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }
    const match = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (!match?.[1] || !match[2]) {
      continue;
    }
    headings.push({
      id: `heading-${index++}`,
      level: match[1].length,
      text: match[2].trim(),
    });
  }
  return headings;
}

export function domainLabelFromUrl(
  url: string | null,
  kind: DocumentKind,
): { readonly badge: string; readonly label: string } {
  if (kind === 'note') {
    return { badge: '笔', label: '个人笔记' };
  }
  if (kind === 'video_note') {
    return { badge: '视', label: '视频笔记' };
  }
  if (!url) {
    return { badge: '文', label: '网页剪藏' };
  }
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes('zhihu.com')) return { badge: '知', label: '知乎' };
    if (host.includes('weixin.qq.com')) return { badge: '微', label: '微信' };
    if (host.includes('github.com')) return { badge: 'GH', label: 'GitHub' };
    if (host.includes('juejin.cn')) return { badge: '掘', label: '掘金' };
    if (host.includes('xiaohongshu.com')) return { badge: '红', label: '小红书' };
    return { badge: '文', label: host };
  } catch {
    return { badge: '文', label: '网页剪藏' };
  }
}
