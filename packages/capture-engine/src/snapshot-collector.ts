import { CAPTURE_DOM_ATTRS, type CaptureMediaHint, type CaptureMetaHints } from '@clipopo/shared';
import { resolveCaptureOptions } from './profiles.js';
import type { CaptureOptions, RawCapturedSnapshot } from './types.js';

export interface SnapshotCollectorConfig {
  readonly attrs: typeof CAPTURE_DOM_ATTRS;
  readonly markHiddenElements: boolean;
  readonly flattenShadowDom: boolean;
  readonly preserveVideos: boolean;
  readonly whitelistedEmbedHosts: readonly string[];
  readonly maxMediaHints: number;
}

export interface SnapshotWindowLike {
  getComputedStyle?(el: Element): {
    readonly display?: string;
    readonly visibility?: string;
    readonly opacity?: string;
  };
}

export function runSnapshotCollector(
  doc: Document,
  win: SnapshotWindowLike,
  config: SnapshotCollectorConfig,
): RawCapturedSnapshot {
  const attrs = config.attrs;
  const isHttpUrl = (raw: string | null | undefined): string | null => {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed, doc.URL || 'https://example.invalid');
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
    } catch {
      return null;
    }
  };

  const resolveEmbedProvider = (src: string): string | null => {
    try {
      const host = new URL(src, doc.URL || 'https://example.invalid').hostname.toLowerCase();
      const matched = config.whitelistedEmbedHosts.some(
        (allowed) => host === allowed || host.endsWith(`.${allowed}`),
      );
      if (!matched) return null;
      if (host.includes('youtu')) return 'youtube';
      if (host.includes('bilibili')) return 'bilibili';
      if (host.includes('vimeo')) return 'vimeo';
      if (host.includes('wistia')) return 'wistia';
      if (host.includes('loom')) return 'loom';
      return host;
    } catch {
      return null;
    }
  };

  const rootEl = doc.documentElement;
  if (!rootEl) {
    return { html: '', pageTitle: doc.title || '', metaHints: {}, mediaHints: [] };
  }

  const isHiddenStyle = (el: Element, tag: string): boolean => {
    const style = win.getComputedStyle?.(el);
    if (!style) return false;
    if (style.display === 'none') return true;
    if (style.visibility !== 'hidden') return false;
    if (el.id === 'js_content' || tag === 'IMG' || tag === 'PICTURE' || tag === 'VIDEO') {
      return false;
    }
    return !el.querySelector(
      'img[data-src], img[data-original], img[data-actualsrc], img[data-backsrc]',
    );
  };

  const freezeVideo = (video: HTMLVideoElement, copy: Element): void => {
    const url =
      isHttpUrl(video.currentSrc) ??
      isHttpUrl(video.getAttribute('src')) ??
      isHttpUrl(video.getAttribute('data-src')) ??
      isHttpUrl(video.getAttribute('data-video-src')) ??
      isHttpUrl(video.getAttribute('data-video-url')) ??
      Array.from(video.querySelectorAll('source[src]'), (source) =>
        isHttpUrl(source.getAttribute('src')),
      ).find(Boolean);
    if (url) copy.setAttribute(attrs.src, url);
    const poster = isHttpUrl(video.getAttribute('poster') || video.getAttribute('data-poster'));
    if (poster) copy.setAttribute(attrs.mediaPoster, poster);
    if (video.videoWidth > 0) copy.setAttribute(attrs.width, String(video.videoWidth));
    if (video.videoHeight > 0) copy.setAttribute(attrs.height, String(video.videoHeight));
    const duration = video.duration;
    const validDuration = Number.isFinite(duration) && duration > 0;
    if (validDuration)
      copy.setAttribute(attrs.mediaDuration, String(Math.round(duration * 10) / 10));
    for (const key of ['autoplay', 'muted', 'loop', 'controls'] as const) {
      if (typeof video[key] === 'boolean') copy.toggleAttribute(key, video[key]);
    }
    const autoMuted = copy.hasAttribute('autoplay') && copy.hasAttribute('muted');
    if (
      !copy.hasAttribute('controls') &&
      copy.hasAttribute('loop') &&
      (autoMuted || (validDuration && duration <= 15))
    ) {
      copy.setAttribute(attrs.mediaDecorative, '1');
    }
  };

  // Read browser-only properties from the live tree, writing solely to the snapshot.
  const freezeTree = (live: Element, copy: Element): void => {
    const tag = live.tagName.toUpperCase();
    if (
      config.markHiddenElements &&
      !['HTML', 'HEAD', 'BODY', 'META', 'LINK'].includes(tag) &&
      isHiddenStyle(live, tag)
    ) {
      copy.setAttribute(attrs.hidden, '1');
      return;
    }
    if (tag === 'IMG') {
      const image = live as HTMLImageElement;
      const url = isHttpUrl(image.currentSrc);
      if (url) {
        copy.setAttribute(attrs.src, url);
        if (image.naturalWidth > 0) copy.setAttribute(attrs.width, String(image.naturalWidth));
        if (image.naturalHeight > 0) copy.setAttribute(attrs.height, String(image.naturalHeight));
      }
    } else if (config.preserveVideos && ['VIDEO', 'VIDEO-JS', 'MUX-PLAYER'].includes(tag)) {
      freezeVideo(live as HTMLVideoElement, copy);
    }
    const shadow = config.flattenShadowDom ? live.shadowRoot : null;
    let parent = copy;
    let children: Element[];
    if (shadow?.mode === 'open') {
      parent = doc.createElement('div');
      parent.setAttribute('data-clipopo-shadow-host', tag.toLowerCase());
      const nodes = Array.from(shadow.childNodes);
      for (const node of nodes) parent.appendChild(node.cloneNode(true));
      children = nodes.filter((node): node is Element => node.nodeType === 1);
      copy.replaceChildren(parent);
    } else {
      children = Array.from(live.children);
    }
    const copies = Array.from(parent.children);
    children.forEach((child, index) => {
      const target = copies[index];
      if (target) freezeTree(child, target);
    });
  };
  const clone = rootEl.cloneNode(true) as Element;
  freezeTree(rootEl, clone);

  const extractBgUrls = (rawStyle: string | null): string[] => {
    if (!rawStyle) return [];
    const found: string[] = [];
    const re = /url\(\s*['"]?(https?:\/\/[^'")\s]+)['"]?\s*\)/gi;
    let m: RegExpExecArray | null = re.exec(rawStyle);
    while (m) {
      const url = isHttpUrl(m[1]);
      if (url) found.push(url);
      m = re.exec(rawStyle);
    }
    return found;
  };

  for (const svg of Array.from(clone.querySelectorAll('svg'))) {
    const svgW = Number.parseFloat(svg.getAttribute('width') || '');
    const svgH = Number.parseFloat(svg.getAttribute('height') || '');
    if (
      Number.isFinite(svgW) &&
      Number.isFinite(svgH) &&
      svgW > 0 &&
      svgH > 0 &&
      svgW <= 32 &&
      svgH <= 32
    ) {
      continue;
    }
    const rescuedUrls = new Set<string>();
    for (const bgUrl of extractBgUrls(svg.getAttribute('style'))) {
      rescuedUrls.add(bgUrl);
    }
    for (const imgChild of Array.from(svg.querySelectorAll('image'))) {
      const href =
        imgChild.getAttribute('href') ||
        imgChild.getAttribute('xlink:href') ||
        imgChild.getAttribute('data-src');
      const resolved = isHttpUrl(href);
      if (resolved) rescuedUrls.add(resolved);
    }
    if (rescuedUrls.size > 0) {
      const container = doc.createElement('p');
      for (const u of rescuedUrls) {
        const imgEl = doc.createElement('img');
        imgEl.setAttribute('src', u);
        imgEl.setAttribute(attrs.src, u);
        container.appendChild(imgEl);
      }
      svg.replaceWith(container);
    }
  }

  const baseNoiseSelector =
    'script:not([type="application/ld+json"]), style, link:not([rel="canonical"]), noscript, ' +
    'meta[name="csrf-token" i], meta[name="csrf-param" i], ' +
    'template, frame, svg, canvas, object, embed, form, input, button, select, textarea, ' +
    `[hidden], [${attrs.hidden}="1"]`;
  for (const el of Array.from(clone.querySelectorAll(baseNoiseSelector))) {
    el.remove();
  }

  if (!config.preserveVideos) {
    for (const el of Array.from(
      clone.querySelectorAll(
        'video, audio, video-js, mux-player, lite-youtube, wistia-player, [data-video-src], [data-video-url], .video-player[data-src], [data-video-player][data-src]',
      ),
    )) {
      el.remove();
    }
  }

  for (const iframe of Array.from(clone.querySelectorAll('iframe'))) {
    const absSrc =
      isHttpUrl(iframe.getAttribute('src')) ?? isHttpUrl(iframe.getAttribute('data-src'));
    const provider = absSrc ? resolveEmbedProvider(absSrc) : null;
    if (!absSrc || !provider || !config.preserveVideos) {
      iframe.remove();
      continue;
    }
    iframe.setAttribute('src', absSrc);
    iframe.setAttribute(attrs.mediaKind, 'embed');
    iframe.setAttribute(attrs.mediaProvider, provider);
  }

  const stripComments = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 8) {
        child.parentNode?.removeChild(child);
      } else if (child.nodeType === 1) {
        stripComments(child);
      }
    }
  };
  stripComments(clone);

  const canonicalHref =
    clone.querySelector('link[rel="canonical"]')?.getAttribute('href')?.trim() || undefined;
  const metaHints: CaptureMetaHints = {
    title: doc.title?.trim() || undefined,
    canonicalUrl: canonicalHref,
    language: rootEl.getAttribute('lang')?.trim() || undefined,
  };

  const mediaHints: CaptureMediaHint[] = [];
  const pushHint = (hint: CaptureMediaHint): void => {
    if (mediaHints.length < config.maxMediaHints) {
      mediaHints.push(hint);
    }
  };
  const parseDim = (val: string | null): number | undefined => {
    if (!val) return undefined;
    const n = Number.parseInt(val, 10);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };

  for (const el of Array.from(clone.querySelectorAll('img, video, audio, iframe'))) {
    const tag = el.tagName.toUpperCase();
    if (tag === 'IMG') {
      const url =
        isHttpUrl(el.getAttribute(attrs.src)) ||
        isHttpUrl(el.getAttribute('src')) ||
        isHttpUrl(el.getAttribute('data-src')) ||
        isHttpUrl(el.getAttribute('data-original')) ||
        isHttpUrl(el.getAttribute('data-actualsrc')) ||
        isHttpUrl(el.getAttribute('data-backsrc'));
      if (!url) continue;
      pushHint({
        kind: 'image',
        url,
        alt: el.getAttribute('alt')?.trim() || undefined,
        width: parseDim(el.getAttribute(attrs.width) || el.getAttribute('width')),
        height: parseDim(el.getAttribute(attrs.height) || el.getAttribute('height')),
      });
    } else if (tag === 'VIDEO') {
      const url = isHttpUrl(el.getAttribute(attrs.src));
      if (!url) continue;
      const sourceEl = Array.from(el.querySelectorAll('source[src]')).find(
        (source) => isHttpUrl(source.getAttribute('src')) === url,
      );
      const rawDur = el.getAttribute(attrs.mediaDuration);
      const parsedDur = rawDur ? Number.parseFloat(rawDur) : Number.NaN;
      const durationSec = Number.isFinite(parsedDur) && parsedDur > 0 ? parsedDur : undefined;
      pushHint({
        kind: 'video',
        url,
        posterUrl:
          isHttpUrl(el.getAttribute(attrs.mediaPoster) || el.getAttribute('poster')) ?? undefined,
        title: el.getAttribute('title')?.trim() || undefined,
        width: parseDim(el.getAttribute(attrs.width) || el.getAttribute('width')),
        height: parseDim(el.getAttribute(attrs.height) || el.getAttribute('height')),
        ...(durationSec !== undefined ? { durationSec } : {}),
        role: el.getAttribute(attrs.mediaDecorative) === '1' ? 'decorative' : 'content',
        mimeType: sourceEl?.getAttribute('type')?.trim() || undefined,
      });
    } else if (tag === 'AUDIO') {
      const sourceEl = el.querySelector('source[src]');
      const url = isHttpUrl(el.getAttribute('src') || sourceEl?.getAttribute('src'));
      if (!url) continue;
      pushHint({
        kind: 'audio',
        url,
        title: el.getAttribute('title')?.trim() || undefined,
        mimeType: sourceEl?.getAttribute('type')?.trim() || undefined,
      });
    } else if (tag === 'IFRAME') {
      const url = isHttpUrl(el.getAttribute('src'));
      if (!url) continue;
      pushHint({
        kind: 'embed',
        url,
        title: el.getAttribute('title')?.trim() || undefined,
        provider: el.getAttribute(attrs.mediaProvider) || undefined,
      });
    }
  }

  return {
    html: '<!doctype html>' + clone.outerHTML,
    pageTitle: doc.title || '',
    metaHints,
    mediaHints,
  };
}

export function buildSnapshotScript(overrides?: Partial<CaptureOptions>): string {
  const opts = resolveCaptureOptions(overrides);
  const config: SnapshotCollectorConfig = {
    attrs: CAPTURE_DOM_ATTRS,
    markHiddenElements: opts.markHiddenElements,
    flattenShadowDom: opts.flattenShadowDom,
    preserveVideos: opts.preserveVideos,
    whitelistedEmbedHosts: opts.whitelistedEmbedHosts,
    maxMediaHints: opts.maxMediaHints,
  };
  return `(${runSnapshotCollector.toString()})(document, window, ${JSON.stringify(config)})`;
}
