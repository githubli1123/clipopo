import {
  formatBlobUri,
  formatClipopoBlobUri,
  parseBlobUriHash,
  parseMediaRefId,
  type DocumentKind,
} from '@clipopo/shared';

export { parseMediaRefId };

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,/i;

export function isSafeHttpUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  return /^https?:\/\//i.test(rawUrl.trim());
}

/**
 * 媒体引用规范化：`media://<id>` 与 `blob://<sha256>` 归一为规范形式，
 * http(s)/data:image 原样保留，其余（含 `javascript:` 等危险协议）一律拒绝。
 */
export function normalizeMediaSrc(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const mediaId = parseMediaRefId(trimmed);
  if (mediaId) {
    return `media://${mediaId}`;
  }
  const blobHash = parseBlobUriHash(trimmed);
  if (blobHash) {
    return formatBlobUri(blobHash);
  }
  return resolveBlobImageSrc(trimmed) ? trimmed : null;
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
