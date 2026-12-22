import { CAPTURE_DOM_ATTRS, type CleanRequest, type MediaAsset } from '@clipopo/shared';
import { resolveUrl } from '../clean.js';
import { pickImgUrl } from '../srcset.js';
import type { PreprocessedHints } from './preprocess.js';

const LAZY_ATTRS = [
  'data-src',
  'data-original',
  'data-actualsrc',
  'data-original-src',
  'data-backsrc',
] as const;

const EMBED_PROVIDER_RULES: ReadonlyArray<{ readonly pattern: RegExp; readonly provider: string }> =
  [
    { pattern: /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/i, provider: 'youtube' },
    { pattern: /(^|\.)bilibili\.com$/i, provider: 'bilibili' },
    { pattern: /(^|\.)vimeo\.com$/i, provider: 'vimeo' },
    { pattern: /(^|\.)wistia\.(net|com)$/i, provider: 'wistia' },
    { pattern: /(^|\.)loom\.com$/i, provider: 'loom' },
  ];

function parsePositiveInt(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function isTrackingPixel(el: Element, width?: number, height?: number): boolean {
  if (width === undefined || height === undefined || width > 2 || height > 2) {
    return false;
  }
  const dataW = parsePositiveInt(el.getAttribute('data-w'));
  if (dataW !== undefined && dataW > 2) {
    return false;
  }
  for (const attr of [CAPTURE_DOM_ATTRS.src, ...LAZY_ATTRS]) {
    const val = el.getAttribute(attr)?.trim();
    if (val && !/^(data:|blob:)/i.test(val)) {
      return false;
    }
  }
  return true;
}

function resolveEmbedProvider(src: string): string | null {
  try {
    const host = new URL(src).hostname.toLowerCase();
    for (const entry of EMBED_PROVIDER_RULES) {
      if (entry.pattern.test(host)) {
        return entry.provider;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function replaceWithMediaPlaceholder(
  doc: Document,
  el: Element,
  mediaId: string,
  alt: string,
): void {
  const placeholder = doc.createElement('img');
  placeholder.setAttribute('src', `media://${mediaId}`);
  placeholder.setAttribute('alt', alt);

  const parent = el.parentElement;
  if (parent && parent.tagName.toUpperCase() === 'P' && parent.children.length === 1) {
    el.replaceWith(placeholder);
    return;
  }
  const wrapper = doc.createElement('p');
  wrapper.appendChild(placeholder);
  el.replaceWith(wrapper);
}

function resolveImgSource(img: Element, baseUrl: string): string | null {
  const frozen = img.getAttribute(CAPTURE_DOM_ATTRS.src);
  if (frozen) {
    const abs = resolveUrl(frozen, baseUrl);
    if (abs) return abs;
  }
  const picked = pickImgUrl(img);
  if (picked) {
    const abs = resolveUrl(picked, baseUrl);
    if (abs) return abs;
  }
  for (const attr of LAZY_ATTRS) {
    const val = img.getAttribute(attr);
    if (val) {
      const abs = resolveUrl(val, baseUrl);
      if (abs) return abs;
    }
  }
  const raw = img.getAttribute('src');
  return raw ? resolveUrl(raw, baseUrl) : null;
}

function resolveVideoSource(
  video: Element,
  baseUrl: string,
): { url: string | null; mime?: string } {
  const frozen = video.getAttribute(CAPTURE_DOM_ATTRS.src);
  if (frozen) {
    const abs = resolveUrl(frozen, baseUrl);
    if (abs) return { url: abs };
  }
  const direct = video.getAttribute('src');
  if (direct) {
    const abs = resolveUrl(direct, baseUrl);
    if (abs) return { url: abs };
  }
  for (const source of Array.from(video.querySelectorAll('source[src]'))) {
    const abs = resolveUrl(source.getAttribute('src') ?? '', baseUrl);
    if (abs) {
      return { url: abs, mime: source.getAttribute('type')?.trim() || undefined };
    }
  }
  return { url: null };
}

export function extractAndNormalizeMedia(
  root: Element,
  baseUrl: string,
  req: CleanRequest,
  preHints?: PreprocessedHints,
): MediaAsset[] {
  const doc = root.ownerDocument;
  const media: MediaAsset[] = [];
  const seenImageUrls = new Set<string>();
  let nextSeq = 1;
  const nextId = (): string => `m${nextSeq++}`;

  const elements = Array.from(root.querySelectorAll('img, video, audio, iframe'));
  for (const el of elements) {
    const tag = el.tagName.toUpperCase();

    if (tag === 'IMG') {
      const width = parsePositiveInt(
        el.getAttribute(CAPTURE_DOM_ATTRS.width) ?? el.getAttribute('width'),
      );
      const height = parsePositiveInt(
        el.getAttribute(CAPTURE_DOM_ATTRS.height) ?? el.getAttribute('height'),
      );
      if (isTrackingPixel(el, width, height)) {
        el.remove();
        continue;
      }
      const absUrl = resolveImgSource(el, baseUrl);
      if (!absUrl || !/^https?:/i.test(absUrl)) {
        el.remove();
        continue;
      }
      const alt = el.getAttribute('alt')?.trim() || undefined;
      const liveHint = req.mediaHints?.find((h) => h.kind === 'live_photo' && h.url === absUrl);

      if (liveHint) {
        if (seenImageUrls.has(absUrl)) {
          el.remove();
          continue;
        }
        seenImageUrls.add(absUrl);
        const id = nextId();
        const resolvedAlt = alt ?? liveHint.alt;
        const resolvedW = width ?? liveHint.width;
        const resolvedH = height ?? liveHint.height;
        media.push({
          id,
          kind: 'live_photo',
          sourceUrl: absUrl,
          posterUrl: liveHint.posterUrl ?? absUrl,
          ...(liveHint.motionUrl ? { motionUrl: liveHint.motionUrl } : {}),
          ...(resolvedAlt ? { alt: resolvedAlt } : {}),
          ...(resolvedW !== undefined ? { width: resolvedW } : {}),
          ...(resolvedH !== undefined ? { height: resolvedH } : {}),
          ...(liveHint.mimeType ? { mimeType: liveHint.mimeType } : {}),
          ...(liveHint.provider ? { provider: liveHint.provider } : {}),
          blobHash: null,
          motionBlobHash: null,
          status: 'pending',
        });
        if (doc) {
          replaceWithMediaPlaceholder(doc, el, id, resolvedAlt ?? 'Live Photo');
        }
        continue;
      }

      el.setAttribute('src', absUrl);
      el.removeAttribute('srcset');
      const picture = el.closest('picture');
      if (picture) {
        picture.replaceWith(el);
      }

      if (!seenImageUrls.has(absUrl)) {
        seenImageUrls.add(absUrl);
        media.push({
          id: nextId(),
          kind: 'image',
          sourceUrl: absUrl,
          ...(alt ? { alt } : {}),
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
          status: 'pending',
        });
      }
      continue;
    }

    if (tag === 'VIDEO') {
      const resolved = resolveVideoSource(el, baseUrl);
      const rawPoster =
        el.getAttribute(CAPTURE_DOM_ATTRS.mediaPoster) ?? el.getAttribute('poster') ?? '';
      const attrPoster = resolveUrl(rawPoster, baseUrl) ?? undefined;
      const prePoster = resolved.url ? preHints?.videoPosters.get(resolved.url) : undefined;
      const hintMatch = req.mediaHints?.find(
        (h) => h.kind === 'video' && (!resolved.url || h.url === resolved.url),
      );
      const posterUrl = attrPoster ?? prePoster ?? hintMatch?.posterUrl;
      const sourceUrl = resolved.url ?? hintMatch?.url ?? posterUrl;
      if (!sourceUrl) {
        el.remove();
        continue;
      }
      const title =
        el.getAttribute('title')?.trim() || el.getAttribute('aria-label')?.trim() || 'Video';
      const width = parsePositiveInt(
        el.getAttribute(CAPTURE_DOM_ATTRS.width) ?? el.getAttribute('width'),
      );
      const height = parsePositiveInt(
        el.getAttribute(CAPTURE_DOM_ATTRS.height) ?? el.getAttribute('height'),
      );
      const mimeType =
        el.querySelector('source[src]')?.getAttribute('type')?.trim() ||
        resolved.mime ||
        hintMatch?.mimeType;
      const preMeta = resolved.url ? preHints?.videoMeta.get(resolved.url) : undefined;
      const rawDuration = el.getAttribute(CAPTURE_DOM_ATTRS.mediaDuration);
      const parsedDuration = rawDuration ? Number.parseFloat(rawDuration) : Number.NaN;
      const durationSec =
        Number.isFinite(parsedDuration) && parsedDuration > 0
          ? parsedDuration
          : (preMeta?.durationSec ?? hintMatch?.durationSec);
      const isDecorative =
        el.getAttribute(CAPTURE_DOM_ATTRS.mediaDecorative) === '1' ||
        preMeta?.decorative === true ||
        hintMatch?.role === 'decorative' ||
        (!el.hasAttribute('controls') &&
          el.hasAttribute('autoplay') &&
          el.hasAttribute('muted') &&
          el.hasAttribute('loop'));
      const id = nextId();
      media.push({
        id,
        kind: 'video',
        sourceUrl,
        ...(posterUrl ? { posterUrl } : {}),
        title,
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        ...(durationSec !== undefined ? { durationSec } : {}),
        role: isDecorative ? 'decorative' : 'content',
        ...(isDecorative ? {} : { archiveState: 'metadata_only' as const }),
        ...(mimeType ? { mimeType } : {}),
        blobHash: null,
        posterBlobHash: null,
        status: 'remote_only',
      });
      if (doc) {
        replaceWithMediaPlaceholder(doc, el, id, title);
      }
      continue;
    }

    if (tag === 'AUDIO') {
      const rawSrc =
        el.getAttribute('src') ?? el.querySelector('source[src]')?.getAttribute('src') ?? '';
      const sourceUrl = resolveUrl(rawSrc, baseUrl);
      if (!sourceUrl) {
        el.remove();
        continue;
      }
      const title = el.getAttribute('title')?.trim() || 'Audio';
      const mimeType = el.querySelector('source[src]')?.getAttribute('type')?.trim() || undefined;
      const id = nextId();
      media.push({
        id,
        kind: 'audio',
        sourceUrl,
        title,
        ...(mimeType ? { mimeType } : {}),
        blobHash: null,
        status: 'remote_only',
      });
      if (doc) {
        replaceWithMediaPlaceholder(doc, el, id, title);
      }
      continue;
    }

    if (tag === 'IFRAME') {
      const sourceUrl = resolveUrl(el.getAttribute('src') ?? '', baseUrl);
      const provider =
        el.getAttribute(CAPTURE_DOM_ATTRS.mediaProvider)?.trim() ||
        (sourceUrl ? resolveEmbedProvider(sourceUrl) : null);
      if (!sourceUrl || !provider) {
        el.remove();
        continue;
      }
      const title = el.getAttribute('title')?.trim() || `${provider} video`;
      const width = parsePositiveInt(el.getAttribute('width'));
      const height = parsePositiveInt(el.getAttribute('height'));
      const id = nextId();
      media.push({
        id,
        kind: 'embed',
        sourceUrl,
        provider,
        title,
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        role: 'content',
        archiveState: 'metadata_only',
        status: 'remote_only',
      });
      if (doc) {
        replaceWithMediaPlaceholder(doc, el, id, title);
      }
    }
  }

  for (const source of Array.from(root.querySelectorAll('source'))) {
    source.remove();
  }

  return media;
}
