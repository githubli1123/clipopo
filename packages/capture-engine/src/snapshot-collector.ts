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
  const mark = (el: Element, attr: string, val: string): void => {
    el.setAttribute(attr, val);
    markedLiveElements.push({ el, attr });
  };
  const rootEl = doc.documentElement;
  if (!rootEl) {
    return { html: '', pageTitle: doc.title || '', metaHints: {}, mediaHints: [] };
  }

  let clone: Element;
  try {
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

    if (config.markHiddenElements && typeof win.getComputedStyle === 'function') {
      for (const el of Array.from(rootEl.querySelectorAll('*'))) {
        const tag = el.tagName.toUpperCase();
        if (['HTML', 'HEAD', 'BODY', 'META', 'LINK'].includes(tag)) continue;
        if (isHiddenStyle(el, tag)) {
          mark(el, attrs.hidden, '1');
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
        mark(img, attrs.src, frozenSrc);
      }
      if (frozenSrc) {
        if (typeof imgProp.naturalWidth === 'number' && imgProp.naturalWidth > 0) {
          mark(img, attrs.width, String(imgProp.naturalWidth));
        }
        if (typeof imgProp.naturalHeight === 'number' && imgProp.naturalHeight > 0) {
          mark(img, attrs.height, String(imgProp.naturalHeight));
        }
      }
    }

    for (const video of Array.from(rootEl.querySelectorAll('video'))) {
      const videoProp = video as unknown as {
        currentSrc?: string;
        videoWidth?: number;
        videoHeight?: number;
        duration?: number;
      };
      const sourceSrc = video.querySelector('source[src]')?.getAttribute('src');
      const frozenSrc = isHttpUrl(videoProp.currentSrc || video.getAttribute('src') || sourceSrc);
      if (frozenSrc) {
        mark(video, attrs.src, frozenSrc);
      }
      const poster = isHttpUrl(video.getAttribute('poster'));
      if (poster) {
        mark(video, attrs.mediaPoster, poster);
      }
      if (typeof videoProp.videoWidth === 'number' && videoProp.videoWidth > 0) {
        mark(video, attrs.width, String(videoProp.videoWidth));
      }
      if (typeof videoProp.videoHeight === 'number' && videoProp.videoHeight > 0) {
        mark(video, attrs.height, String(videoProp.videoHeight));
      }
      const duration = videoProp.duration;
      const validDuration =
        typeof duration === 'number' && Number.isFinite(duration) && duration > 0;
      if (validDuration) {
        mark(video, attrs.mediaDuration, String(Math.round(duration * 10) / 10));
      }
      const noControls = !video.hasAttribute('controls');
      const isLoop = video.hasAttribute('loop');
      const isAutoMuted = video.hasAttribute('autoplay') && video.hasAttribute('muted');
      const isShortLoop = isLoop && validDuration && duration <= 15;
      if (noControls && ((isAutoMuted && isLoop) || isShortLoop)) {
        mark(video, attrs.mediaDecorative, '1');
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
      const sourceEl = el.querySelector('source[src]');
      const url = isHttpUrl(
        el.getAttribute(attrs.src) || el.getAttribute('src') || sourceEl?.getAttribute('src'),
      );
      if (!url) continue;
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
