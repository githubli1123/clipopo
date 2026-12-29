import { CAPTURE_DOM_ATTRS, type CleanRequest } from '@clipopo/shared';
import { imgSrcFallback, resolveUrl } from '../clean.js';
import { pickImgUrl } from '../srcset.js';

const LAZY_IMG_CHECK_ATTRS = [
  CAPTURE_DOM_ATTRS.src,
  'data-src',
  'data-original',
  'data-actualsrc',
  'data-original-src',
  'data-backsrc',
] as const;

export function parseDim(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function resolveImgSource(img: Element, baseUrl: string): string | null {
  const frozen = resolveUrl(img.getAttribute(CAPTURE_DOM_ATTRS.src) ?? '', baseUrl);
  if (frozen) return frozen;
  const picked = resolveUrl(pickImgUrl(img) ?? '', baseUrl);
  if (picked) return picked;
  for (const attr of LAZY_IMG_CHECK_ATTRS) {
    const url = resolveUrl(img.getAttribute(attr) ?? '', baseUrl);
    if (url) return url;
  }
  return null;
}

export function hasRealLazySource(img: Element): boolean {
  for (const attr of LAZY_IMG_CHECK_ATTRS) {
    const val = img.getAttribute(attr)?.trim();
    if (val && !/^(data:|blob:)/i.test(val)) {
      return true;
    }
  }
  const dataW = parseDim(img.getAttribute('data-w'));
  return dataW !== undefined && dataW > 2;
}

export function preprocessDocument(doc: Document, req: CleanRequest): void {
  const root = doc.body ?? doc.documentElement;
  if (!root) return;

  for (const hiddenEl of Array.from(root.querySelectorAll(`[${CAPTURE_DOM_ATTRS.hidden}="1"]`))) {
    hiddenEl.remove();
  }

  // Promote lazy/frozen image URLs before evaluating tracking pixels.
  imgSrcFallback(root);

  for (const img of Array.from(root.querySelectorAll('img'))) {
    const frozen = img.getAttribute(CAPTURE_DOM_ATTRS.src);
    const resolved = frozen ? resolveUrl(frozen, req.url) : null;
    if (resolved) {
      img.setAttribute('src', resolved);
    }

    const w = parseDim(img.getAttribute(CAPTURE_DOM_ATTRS.width) ?? img.getAttribute('width'));
    const h = parseDim(img.getAttribute(CAPTURE_DOM_ATTRS.height) ?? img.getAttribute('height'));
    const currentSrc = img.getAttribute('src')?.trim() ?? '';
    const isDataPlaceholder = /^(data:|blob:)/i.test(currentSrc);

    if (
      !isDataPlaceholder &&
      !hasRealLazySource(img) &&
      w !== undefined &&
      h !== undefined &&
      w <= 2 &&
      h <= 2
    ) {
      img.remove();
      continue;
    }
    const isPlaceholderDim =
      w !== undefined && h !== undefined && w <= 2 && h <= 2 && hasRealLazySource(img);
    if (isPlaceholderDim) {
      img.removeAttribute('width');
      img.removeAttribute('height');
    } else if (!isDataPlaceholder) {
      if (w !== undefined && !img.hasAttribute('width')) {
        img.setAttribute('width', String(w));
      }
      if (h !== undefined && !img.hasAttribute('height')) {
        img.setAttribute('height', String(h));
      }
    }
  }
}
