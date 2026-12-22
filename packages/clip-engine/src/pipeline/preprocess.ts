import { CAPTURE_DOM_ATTRS, type CleanRequest } from '@clipopo/shared';
import { imgSrcFallback, resolveUrl } from '../clean.js';

export interface PreprocessedVideoMeta {
  readonly durationSec?: number;
  readonly decorative?: boolean;
}

export interface PreprocessedHints {
  readonly videoPosters: ReadonlyMap<string, string>;
  readonly videoMeta: ReadonlyMap<string, PreprocessedVideoMeta>;
}

const LAZY_IMG_CHECK_ATTRS = [
  CAPTURE_DOM_ATTRS.src,
  'data-src',
  'data-original',
  'data-actualsrc',
  'data-original-src',
  'data-backsrc',
] as const;

function parseDim(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function hasRealLazySource(img: Element): boolean {
  for (const attr of LAZY_IMG_CHECK_ATTRS) {
    const val = img.getAttribute(attr)?.trim();
    if (val && !/^(data:|blob:)/i.test(val)) {
      return true;
    }
  }
  const dataW = parseDim(img.getAttribute('data-w'));
  return dataW !== undefined && dataW > 2;
}

export function preprocessDocument(doc: Document, req: CleanRequest): PreprocessedHints {
  const videoPosters = new Map<string, string>();
  const videoMeta = new Map<string, PreprocessedVideoMeta>();
  const root = doc.body ?? doc.documentElement;
  if (!root) {
    return { videoPosters, videoMeta };
  }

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

  for (const video of Array.from(root.querySelectorAll('video'))) {
    const w = parseDim(video.getAttribute(CAPTURE_DOM_ATTRS.width) ?? video.getAttribute('width'));
    const h = parseDim(
      video.getAttribute(CAPTURE_DOM_ATTRS.height) ?? video.getAttribute('height'),
    );
    if (w !== undefined && !video.hasAttribute('width')) {
      video.setAttribute('width', String(w));
    }
    if (h !== undefined && !video.hasAttribute('height')) {
      video.setAttribute('height', String(h));
    }

    const rawSrc =
      video.getAttribute(CAPTURE_DOM_ATTRS.src) ??
      video.getAttribute('src') ??
      video.querySelector('source[src]')?.getAttribute('src') ??
      '';
    const resolvedSrc = rawSrc ? resolveUrl(rawSrc, req.url) : null;
    if (resolvedSrc && !video.getAttribute('src')) {
      video.setAttribute('src', resolvedSrc);
    }

    const rawPoster =
      video.getAttribute(CAPTURE_DOM_ATTRS.mediaPoster) ?? video.getAttribute('poster') ?? '';
    const resolvedPoster = rawPoster ? resolveUrl(rawPoster, req.url) : null;
    if (resolvedPoster) {
      if (!video.getAttribute('poster')) {
        video.setAttribute('poster', resolvedPoster);
      }
      if (resolvedSrc) {
        videoPosters.set(resolvedSrc, resolvedPoster);
      }
    }

    if (resolvedSrc) {
      const rawDuration = video.getAttribute(CAPTURE_DOM_ATTRS.mediaDuration);
      const parsedDuration = rawDuration ? Number.parseFloat(rawDuration) : Number.NaN;
      const durationSec =
        Number.isFinite(parsedDuration) && parsedDuration > 0 ? parsedDuration : undefined;
      const decorative =
        video.getAttribute(CAPTURE_DOM_ATTRS.mediaDecorative) === '1' ||
        (!video.hasAttribute('controls') &&
          video.hasAttribute('autoplay') &&
          video.hasAttribute('muted') &&
          video.hasAttribute('loop'));
      videoMeta.set(resolvedSrc, {
        ...(durationSec !== undefined ? { durationSec } : {}),
        ...(decorative ? { decorative: true } : {}),
      });
    }
  }

  return { videoPosters, videoMeta };
}
