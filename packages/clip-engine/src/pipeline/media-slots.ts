import {
  CAPTURE_DOM_ATTRS as attrs,
  type CaptureMediaHint,
  type CleanRequest,
  type MediaAsset,
  type MediaReconciliation,
} from '@clipopo/shared';
import { resolveUrl } from '../clean.js';
import { parseDim, resolveImgSource } from './preprocess.js';

const EMBED_SELECTOR = 'iframe, lite-youtube[videoid], wistia-player[media-id]';
const PLAYER_SELECTOR = [
  '[data-video-src]',
  '[data-video-url]',
  '.video-player[data-src]',
  '[data-video-player][data-src]',
  'video-js',
  'mux-player',
  `[${attrs.mediaKind}="video"]`,
].join(', ');
const EMBED_PROVIDERS: readonly [RegExp, string][] = [
  [/(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/, 'youtube'],
  [/(^|\.)bilibili\.com$/, 'bilibili'],
  [/(^|\.)vimeo\.com$/, 'vimeo'],
  [/(^|\.)wistia\.(net|com)$/, 'wistia'],
  [/(^|\.)loom\.com$/, 'loom'],
];

type SlotAsset = Omit<MediaAsset, 'id' | 'kind'> & { kind: 'video' | 'embed' | 'live_photo' };
export type MediaSlots = ReadonlyMap<string, SlotAsset>;

function httpUrl(raw: string | null, base: string): string | undefined {
  const url = resolveUrl(raw ?? '', base);
  return url && /^https?:/i.test(url) ? url : undefined;
}

function dimensions(el: Element, hint?: CaptureMediaHint) {
  const width = parseDim(el.getAttribute(attrs.width) ?? el.getAttribute('width')) ?? hint?.width;
  const height =
    parseDim(el.getAttribute(attrs.height) ?? el.getAttribute('height')) ?? hint?.height;
  return { ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) };
}

function captionOf(el: Element): string | undefined {
  const caption =
    el.closest('figure')?.querySelector('figcaption') ?? el.querySelector('figcaption');
  const next = el.nextElementSibling;
  return (
    caption?.textContent?.trim() ||
    (next?.matches('figcaption, .caption, .video-caption') ? next.textContent?.trim() : undefined)
  );
}

function livePhoto(
  img: Element,
  sourceUrl: string,
  baseUrl: string,
  hint?: CaptureMediaHint,
): SlotAsset {
  const alt = img.getAttribute('alt')?.trim() || hint?.alt;
  const motionUrl = hint?.motionUrl ?? httpUrl(img.getAttribute(attrs.motionSrc), baseUrl);
  return {
    kind: 'live_photo',
    sourceUrl,
    posterUrl: hint?.posterUrl ?? sourceUrl,
    ...(motionUrl ? { motionUrl } : {}),
    ...(alt ? { alt } : {}),
    ...dimensions(img, hint),
    ...(hint?.mimeType ? { mimeType: hint.mimeType } : {}),
    ...(hint?.provider ? { provider: hint.provider } : {}),
    blobHash: null,
    motionBlobHash: null,
    status: 'pending',
  };
}

function embedSource(el: Element, base: string): string | undefined {
  if (el.matches('lite-youtube'))
    return `https://www.youtube.com/embed/${encodeURIComponent(el.getAttribute('videoid') ?? '')}`;
  if (el.matches('wistia-player'))
    return `https://fast.wistia.net/embed/iframe/${encodeURIComponent(el.getAttribute('media-id') ?? '')}`;
  return httpUrl(el.getAttribute('src'), base) ?? httpUrl(el.getAttribute('data-src'), base);
}

function embedAsset(el: Element, req: CleanRequest): SlotAsset | null {
  const sourceUrl = embedSource(el, req.url);
  if (!sourceUrl) return null;
  const host = new URL(sourceUrl).hostname;
  const provider = EMBED_PROVIDERS.find(([pattern]) => pattern.test(host))?.[1];
  if (!provider) return null;
  const hint = req.mediaHints?.find((h) => h.kind === 'embed' && h.url === sourceUrl);
  const title =
    el.getAttribute('title')?.trim() ||
    el.getAttribute('aria-label')?.trim() ||
    hint?.title ||
    `${provider} video`;
  const posterUrl =
    httpUrl(el.getAttribute('poster') || el.getAttribute('data-poster'), req.url) ??
    hint?.posterUrl;
  return {
    kind: 'embed',
    sourceUrl,
    provider,
    title,
    ...dimensions(el, hint),
    ...(posterUrl ? { posterUrl } : {}),
    role: 'content',
    archiveState: 'metadata_only',
    status: 'remote_only',
  };
}

function videoAsset(el: Element, req: CleanRequest, singleHint?: CaptureMediaHint): SlotAsset {
  const sources = Array.from(el.querySelectorAll('source[src]'));
  const wrapper = el.parentElement?.closest(PLAYER_SELECTOR);
  const direct = [attrs.src, 'src', 'data-video-src', 'data-video-url', 'data-src']
    .map((key) => httpUrl(el.getAttribute(key), req.url))
    .find(Boolean);
  const source = sources.find((node) => {
    const url = httpUrl(node.getAttribute('src'), req.url);
    return direct ? url === direct : Boolean(url);
  });
  const resolved =
    direct ??
    httpUrl(source?.getAttribute('src') ?? null, req.url) ??
    httpUrl(
      wrapper?.getAttribute('data-video-src') ||
        wrapper?.getAttribute('data-video-url') ||
        wrapper?.getAttribute('data-src') ||
        null,
      req.url,
    );
  const hint = resolved
    ? req.mediaHints?.find((h) => h.kind === 'video' && h.url === resolved)
    : singleHint;
  const sourceUrl = resolved ?? httpUrl(hint?.url ?? null, req.url);
  const posterUrl =
    httpUrl(
      el.getAttribute(attrs.mediaPoster) ||
        el.getAttribute('poster') ||
        el.getAttribute('data-poster') ||
        wrapper?.getAttribute('data-poster') ||
        el.querySelector('img')?.getAttribute('src') ||
        null,
      req.url,
    ) ?? hint?.posterUrl;
  const title =
    el.getAttribute('title')?.trim() ||
    el.getAttribute('aria-label')?.trim() ||
    wrapper?.getAttribute('title')?.trim() ||
    hint?.title ||
    'Video';
  const mimeType = source?.getAttribute('type')?.trim() || hint?.mimeType;
  const duration = Number(el.getAttribute(attrs.mediaDuration) || el.getAttribute('data-duration'));
  const durationSec = Number.isFinite(duration) && duration > 0 ? duration : hint?.durationSec;
  const decorative =
    !el.hasAttribute('controls') &&
    (el.getAttribute(attrs.mediaDecorative) === '1' ||
      hint?.role === 'decorative' ||
      (el.hasAttribute('autoplay') && el.hasAttribute('muted') && el.hasAttribute('loop')));
  return {
    kind: 'video',
    sourceUrl: sourceUrl ?? req.url,
    ...(hint?.provider ? { provider: hint.provider } : {}),
    title,
    ...dimensions(el, hint),
    ...(posterUrl ? { posterUrl } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    role: decorative ? 'decorative' : 'content',
    ...(decorative
      ? {}
      : { archiveState: sourceUrl ? ('metadata_only' as const) : ('failed' as const) }),
    blobHash: null,
    posterBlobHash: null,
    status: 'remote_only',
  };
}

function placeSlot(el: Element, slotId: string): void {
  const doc = el.ownerDocument;
  const img = doc.createElement('img');
  // Defuddle strips data attributes but retains the image URI.
  img.setAttribute('src', `media://${slotId}`);
  // A long alt here would make Defuddle synthesize a duplicate figcaption.
  img.setAttribute('alt', '');
  const target = el.closest('picture') ?? el;
  if (target.parentElement?.matches('p, figure, a')) {
    img.setAttribute('data-clipopo-slot', slotId);
    target.replaceWith(img);
    return;
  }
  const figure = doc.createElement('figure');
  figure.setAttribute('data-clipopo-slot', slotId);
  figure.appendChild(img);
  target.replaceWith(figure);
}

export function protectMediaSlots(root: Element, req: CleanRequest): MediaSlots {
  const slots = new Map<string, SlotAsset>();
  for (const node of Array.from(root.querySelectorAll('[data-clipopo-slot]'))) {
    node.removeAttribute('data-clipopo-slot');
  }
  // Only accepted players can take precedence over their enclosing video container.
  const embeds = new Map<Element, SlotAsset>();
  for (const el of Array.from(root.querySelectorAll(EMBED_SELECTOR))) {
    const embed = embedAsset(el, req);
    if (embed) embeds.set(el, embed);
    else el.remove();
  }
  const liveHints = new Map(
    req.mediaHints?.filter((h) => h.kind === 'live_photo').map((h) => [h.url, h]),
  );
  const videos = req.mediaHints?.filter((h) => h.kind === 'video');
  const singleHint =
    videos?.length === 1 && root.querySelectorAll('video').length === 1 ? videos[0] : undefined;
  let contentCount = 0;
  let decorativeCount = 0;
  const players = `video, ${EMBED_SELECTOR}, ${PLAYER_SELECTOR}`;
  const candidates = root.querySelectorAll(`img, ${players}`);
  for (const el of Array.from(candidates)) {
    if (!root.contains(el)) continue;
    let asset = embeds.get(el);
    if (el.matches('img')) {
      if (/^media:/i.test(el.getAttribute('src')?.trim() ?? '')) {
        el.remove();
        continue;
      }
      if (!liveHints.size && !el.hasAttribute(attrs.motionSrc)) continue;
      const url = resolveImgSource(el, req.url);
      if (!url || !/^https?:/i.test(url)) continue;
      const hint = liveHints.get(url);
      if (!hint && !el.hasAttribute(attrs.motionSrc)) continue;
      asset = livePhoto(el, url, req.url, hint);
    } else if (!asset) {
      if (!el.matches('video') && el.querySelector(players)) continue;
      asset = videoAsset(el, req, el.matches('video') ? singleHint : undefined);
    }
    const caption = captionOf(el);
    if (caption) asset.caption = caption;
    const slotId = asset.role === 'decorative' ? `d${++decorativeCount}` : `s${++contentCount}`;
    slots.set(slotId, asset);
    placeSlot(el, slotId);
  }
  return slots;
}

export function reconcileMediaSlots(
  slots: MediaSlots,
  retained: ReadonlySet<string> = new Set(),
): MediaReconciliation | undefined {
  const missing: MediaReconciliation['missing'] = [];
  let candidateCount = 0;
  for (const [slotId, asset] of slots) {
    if (asset.role === 'decorative') continue;
    candidateCount++;
    if (retained.has(slotId)) continue;
    const title = asset.title ?? asset.alt;
    missing.push({
      slotId,
      kind: asset.kind,
      ...(asset.archiveState !== 'failed' ? { sourceUrl: asset.sourceUrl } : {}),
      ...(title ? { title } : {}),
    });
  }
  return candidateCount ? { candidateCount, missing } : undefined;
}
