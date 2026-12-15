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
      return host;
    } catch {
      return null;
    }
  };

  const inlineOpenShadowDom = (liveEl: Element, cloneEl: Element): void => {
    const shadowRoot = (liveEl as { shadowRoot?: ShadowRoot | null }).shadowRoot;
    if (shadowRoot && shadowRoot.mode === 'open') {
      const wrapper = doc.createElement('div');
      wrapper.setAttribute('data-clipopo-shadow-host', liveEl.tagName.toLowerCase());
      for (const node of Array.from(shadowRoot.childNodes)) {
        wrapper.appendChild(node.cloneNode(true));
      }
      cloneEl.replaceChildren(wrapper);
      return;
    }
    const liveChildren = Array.from(liveEl.children);
    const cloneChildren = Array.from(cloneEl.children);
    const count = Math.min(liveChildren.length, cloneChildren.length);
    for (let i = 0; i < count; i++) {
      const lc = liveChildren[i];
      const cc = cloneChildren[i];
      if (lc && cc) inlineOpenShadowDom(lc, cc);
    }
  };

  const markedLiveElements: Array<{ el: Element; attr: string }> = [];
  const rootEl = doc.documentElement;
  if (!rootEl) {
    return { html: '', pageTitle: doc.title || '', metaHints: {}, mediaHints: [] };
  }

  let clone: Element;
  try {
    if (config.markHiddenElements && typeof win.getComputedStyle === 'function') {
      for (const el of Array.from(rootEl.querySelectorAll('*'))) {
        const tag = el.tagName.toUpperCase();
        if (
          tag === 'HTML' ||
          tag === 'HEAD' ||
          tag === 'BODY' ||
          tag === 'META' ||
          tag === 'LINK'
        ) {
          continue;
        }
        const style = win.getComputedStyle(el);
        if (
          style &&
          (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')
        ) {
          el.setAttribute(attrs.hidden, '1');
          markedLiveElements.push({ el, attr: attrs.hidden });
        }
      }
    }

    for (const img of Array.from(rootEl.querySelectorAll('img'))) {
      const imgProp = img as unknown as {
        currentSrc?: string;
        naturalWidth?: number;
        naturalHeight?: number;
      };
      const frozenSrc = isHttpUrl(imgProp.currentSrc);
      if (frozenSrc && !img.hasAttribute(attrs.src)) {
        img.setAttribute(attrs.src, frozenSrc);
        markedLiveElements.push({ el: img, attr: attrs.src });
      }
      if (typeof imgProp.naturalWidth === 'number' && imgProp.naturalWidth > 0) {
        img.setAttribute(attrs.width, String(imgProp.naturalWidth));
        markedLiveElements.push({ el: img, attr: attrs.width });
      }
      if (typeof imgProp.naturalHeight === 'number' && imgProp.naturalHeight > 0) {
        img.setAttribute(attrs.height, String(imgProp.naturalHeight));
        markedLiveElements.push({ el: img, attr: attrs.height });
      }
    }

    for (const video of Array.from(rootEl.querySelectorAll('video'))) {
      const videoProp = video as unknown as {
        currentSrc?: string;
        videoWidth?: number;
        videoHeight?: number;
      };
      const sourceSrc = video.querySelector('source[src]')?.getAttribute('src');
      const frozenSrc = isHttpUrl(videoProp.currentSrc || video.getAttribute('src') || sourceSrc);
      if (frozenSrc) {
        video.setAttribute(attrs.src, frozenSrc);
        markedLiveElements.push({ el: video, attr: attrs.src });
      }
      const poster = isHttpUrl(video.getAttribute('poster'));
      if (poster) {
        video.setAttribute(attrs.mediaPoster, poster);
        markedLiveElements.push({ el: video, attr: attrs.mediaPoster });
      }
      if (typeof videoProp.videoWidth === 'number' && videoProp.videoWidth > 0) {
        video.setAttribute(attrs.width, String(videoProp.videoWidth));
        markedLiveElements.push({ el: video, attr: attrs.width });
      }
      if (typeof videoProp.videoHeight === 'number' && videoProp.videoHeight > 0) {
        video.setAttribute(attrs.height, String(videoProp.videoHeight));
        markedLiveElements.push({ el: video, attr: attrs.height });
      }
    }

    clone = rootEl.cloneNode(true) as Element;
    if (config.flattenShadowDom) {
      inlineOpenShadowDom(rootEl, clone);
    }
  } finally {
    for (const item of markedLiveElements) {
      item.el.removeAttribute(item.attr);
    }
  }

  const baseNoiseSelector =
    'script:not([type="application/ld+json"]), style, link:not([rel="canonical"]), noscript, ' +
    'template, frame, svg, canvas, object, embed, form, input, button, select, textarea, ' +
    `[hidden], [${attrs.hidden}="1"]`;
  for (const el of Array.from(clone.querySelectorAll(baseNoiseSelector))) {
    el.remove();
  }

  if (!config.preserveVideos) {
    for (const el of Array.from(clone.querySelectorAll('video, audio'))) {
      el.remove();
    }
  }

  for (const iframe of Array.from(clone.querySelectorAll('iframe'))) {
    const absSrc = isHttpUrl(iframe.getAttribute('src'));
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
      const url = isHttpUrl(el.getAttribute(attrs.src) || el.getAttribute('src'));
      if (!url) continue;
      pushHint({
        kind: 'image',
        url,
        alt: el.getAttribute('alt')?.trim() || undefined,
        width: parseDim(el.getAttribute(attrs.width) || el.getAttribute('width')),
        height: parseDim(el.getAttribute(attrs.height) || el.getAttribute('height')),
      });
    } else if (tag === 'VIDEO') {
      const sourceEl = el.querySelector('source[src]');
      const url = isHttpUrl(
        el.getAttribute(attrs.src) || el.getAttribute('src') || sourceEl?.getAttribute('src'),
      );
      if (!url) continue;
      pushHint({
        kind: 'video',
        url,
        posterUrl:
          isHttpUrl(el.getAttribute(attrs.mediaPoster) || el.getAttribute('poster')) ?? undefined,
        title: el.getAttribute('title')?.trim() || undefined,
        width: parseDim(el.getAttribute(attrs.width) || el.getAttribute('width')),
        height: parseDim(el.getAttribute(attrs.height) || el.getAttribute('height')),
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
