import { CAPTURE_DOM_ATTRS, type CleanRequest } from '@clipopo/shared';
import { imgSrcFallback, resolveUrl } from '../clean.js';

export interface PreprocessedHints {
  readonly videoPosters: ReadonlyMap<string, string>;
}

function parseDim(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function preprocessDocument(doc: Document, req: CleanRequest): PreprocessedHints {
  const videoPosters = new Map<string, string>();
  const root = doc.body ?? doc.documentElement;
  if (!root) {
    return { videoPosters };
  }

  for (const hiddenEl of Array.from(root.querySelectorAll(`[${CAPTURE_DOM_ATTRS.hidden}="1"]`))) {
    hiddenEl.remove();
  }

  for (const img of Array.from(root.querySelectorAll('img'))) {
    const w = parseDim(img.getAttribute(CAPTURE_DOM_ATTRS.width) ?? img.getAttribute('width'));
    const h = parseDim(img.getAttribute(CAPTURE_DOM_ATTRS.height) ?? img.getAttribute('height'));
    if (w !== undefined && h !== undefined && w <= 2 && h <= 2) {
      img.remove();
      continue;
    }
    if (w !== undefined && !img.hasAttribute('width')) {
      img.setAttribute('width', String(w));
    }
    if (h !== undefined && !img.hasAttribute('height')) {
      img.setAttribute('height', String(h));
    }

    const frozen = img.getAttribute(CAPTURE_DOM_ATTRS.src);
    const resolved = frozen ? resolveUrl(frozen, req.url) : null;
    if (resolved) {
      img.setAttribute('src', resolved);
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
  }

  imgSrcFallback(root);
  return { videoPosters };
}
