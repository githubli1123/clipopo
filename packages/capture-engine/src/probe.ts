import type { SiteSpec } from '@clipopo/shared';
import {
  DEFAULT_CHALLENGE_HTML_PATTERNS,
  DEFAULT_CHALLENGE_TITLE_PATTERNS,
  DEFAULT_LOGIN_PATH_PREFIXES,
} from '@clipopo/site-specs';

export {
  buildDismissModalScript,
  runDismissSoftModals,
  type DismissModalConfig,
} from './dismiss-modals.js';

export type PageGateKind = 'transient_wait' | 'soft_modal' | 'login_wall' | 'challenge';

export interface PageProbeResult {
  readonly url: string;
  readonly pathname: string;
  readonly title: string;
  readonly readyState: string;
  readonly contentReady: boolean;
  readonly hasBodyContent: boolean;
  readonly visibleTextLength: number;
  readonly hasVisibleMedia: boolean;
  readonly isSkeletonOnly: boolean;
  readonly redirectTargetUrl: string | null;
  readonly gate: {
    readonly kind: PageGateKind;
    readonly reason: string;
  } | null;
}

export interface ProbeWindowLike {
  readonly location?: {
    readonly href?: string;
    readonly pathname?: string;
    readonly search?: string;
  };
  getComputedStyle?(el: Element): { readonly display?: string; readonly visibility?: string };
}

export interface ProbeScriptConfig {
  readonly specId: string;
  readonly readySelectors: readonly string[];
  readonly minReadyTextLength: number;
  readonly transientPathPrefixes: readonly string[];
  readonly softModalCloseSelectors: readonly string[];
  readonly softModalContainerSelectors: readonly string[];
  readonly hardLoginPathPrefixes: readonly string[];
  readonly hardLoginSelectors: readonly string[];
  readonly hardLoginTexts: readonly string[];
  readonly challengeTitlePatterns: readonly string[];
  readonly challengeHtmlPatterns: readonly string[];
  readonly allowTransientWait: boolean;
}

export function runPageProbe(
  doc: Document,
  win: ProbeWindowLike,
  config: ProbeScriptConfig,
): PageProbeResult {
  const url = win.location?.href || doc.URL || '';
  const title = (doc.title || '').trim();
  const readyState = doc.readyState || 'loading';
  let pathname = win.location?.pathname || '/';
  let redirectTargetUrl: string | null = null;

  try {
    const parsed = new URL(url || 'https://example.invalid/');
    pathname = parsed.pathname || '/';
    for (const key of ['redirectPath', 'redirect_url', 'redirect', 'next']) {
      const candidate = parsed.searchParams.get(key);
      if (!candidate) continue;
      try {
        const target = new URL(candidate, parsed.origin);
        if (target.protocol === 'http:' || target.protocol === 'https:') {
          redirectTargetUrl = target.href;
          break;
        }
      } catch {
        // Ignore malformed redirect parameter
      }
    }
  } catch {
    // Keep fallback pathname
  }

  const EXCLUDED_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'SVG',
    'HEAD',
    'META',
    'LINK',
  ]);

  const isElementHidden = (el: Element): boolean => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') {
      return true;
    }
    if (typeof win.getComputedStyle === 'function') {
      const style = win.getComputedStyle(el);
      if (style.display === 'none') return true;
      return style.visibility === 'hidden' && el.id !== 'js_content';
    }
    const inline = (el.getAttribute('style') || '').toLowerCase();
    if (/display\s*:\s*none/.test(inline)) return true;
    return /visibility\s*:\s*hidden/.test(inline) && el.id !== 'js_content';
  };

  const hasAncestorHidden = (el: Element, stopAt: Element | null): boolean => {
    let cur: Element | null = el;
    while (cur && cur !== stopAt) {
      const tag = (cur.tagName || '').toUpperCase();
      if (EXCLUDED_TAGS.has(tag) || isElementHidden(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const collectVisibleText = (root: Element | null): string => {
    if (!root) return '';
    const parts: string[] = [];
    const stack: Node[] = [root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      if (node.nodeType === 3) {
        const txt = (node.textContent || '').trim();
        if (txt) parts.push(txt);
        continue;
      }
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      const tag = (el.tagName || '').toUpperCase();
      if (EXCLUDED_TAGS.has(tag) || isElementHidden(el)) continue;
      const kids = el.childNodes;
      for (let i = kids.length - 1; i >= 0; i--) {
        const child = kids[i];
        if (child) stack.push(child);
      }
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  };

  const isTinyTrackingPixel = (img: Element): boolean => {
    if (
      img.getAttribute('data-src') ||
      img.getAttribute('data-original') ||
      img.getAttribute('data-actualsrc')
    ) {
      return false;
    }
    const w = Number.parseInt(img.getAttribute('width') || '', 10);
    const h = Number.parseInt(img.getAttribute('height') || '', 10);
    return Number.isFinite(w) && Number.isFinite(h) && w <= 1 && h <= 1;
  };

  const checkVisibleMedia = (root: Element | null): boolean => {
    if (!root) return false;
    for (const el of Array.from(root.querySelectorAll('img, video, audio, canvas, iframe'))) {
      if (hasAncestorHidden(el, root)) continue;
      const tag = (el.tagName || '').toUpperCase();
      if (tag === 'IMG') {
        const imgProp = el as unknown as { currentSrc?: string };
        const src = (
          imgProp.currentSrc ||
          el.getAttribute('src') ||
          el.getAttribute('data-src') ||
          el.getAttribute('data-original') ||
          el.getAttribute('data-actualsrc') ||
          ''
        ).trim();
        if (src && !isTinyTrackingPixel(el)) return true;
        continue;
      }
      if (tag === 'IFRAME') {
        const src = (el.getAttribute('src') || '').toLowerCase();
        if (src.includes('challenges.cloudflare.com')) continue;
        const w = Number.parseInt(el.getAttribute('width') || '', 10);
        const h = Number.parseInt(el.getAttribute('height') || '', 10);
        if (Number.isFinite(w) && Number.isFinite(h) && w === 0 && h === 0) continue;
        return true;
      }
      return true;
    }
    return false;
  };

  const SKELETON_SELECTOR =
    '[aria-busy="true"], [role="progressbar"], #loading-x-anim-svgs, #placeholder, [class*="skeleton"], [class*="Skeleton"], [class*="shimmer"], [class*="Shimmer"]';

  const checkSkeletonOnly = (root: Element | null, textLen: number, hasMedia: boolean): boolean => {
    if (!root || hasMedia || textLen >= 20) return false;
    try {
      for (const el of Array.from(root.querySelectorAll(SKELETON_SELECTOR))) {
        if (!hasAncestorHidden(el, root)) return true;
      }
    } catch {
      return false;
    }
    return false;
  };

  const visibleText = collectVisibleText(doc.body);
  const visibleTextLength = visibleText.replace(/\s+/g, '').length;
  const hasVisibleMedia = checkVisibleMedia(doc.body);
  const isSkeletonOnly = checkSkeletonOnly(doc.body, visibleTextLength, hasVisibleMedia);
  const hasBodyContent = (visibleTextLength > 0 || hasVisibleMedia) && !isSkeletonOnly;

  const linuxTopic = url.startsWith('https://linux.do/t/');
  const hasReadyMatch = (): boolean => {
    if (linuxTopic) {
      const first = doc.querySelector('article#post_1 .cooked');
      const heading = doc.querySelector('#topic-title h1');
      if (!first || !heading || hasAncestorHidden(first, null) || hasAncestorHidden(heading, null))
        return false;
      return Boolean(
        collectVisibleText(heading) && (collectVisibleText(first) || checkVisibleMedia(first)),
      );
    }
    if (config.specId === 'generic') {
      return (readyState === 'complete' || readyState === 'interactive') && hasBodyContent;
    }
    for (const sel of config.readySelectors) {
      let el: Element | null;
      try {
        el = doc.querySelector(sel);
      } catch {
        el = null;
      }
      if (!el) continue;
      const textLen = collectVisibleText(el).replace(/\s+/g, '').length;
      if (textLen >= config.minReadyTextLength) return true;
      if (checkVisibleMedia(el) || Boolean(el.querySelector('pre, table'))) return true;
    }
    return false;
  };

  const matchesAnyPattern = (text: string, patterns: readonly string[]): string | null => {
    for (const pat of patterns) {
      if (!pat) continue;
      try {
        if (new RegExp(pat, 'i').test(text)) return pat;
      } catch {
        if (text.toLowerCase().includes(pat.toLowerCase())) return pat;
      }
    }
    return null;
  };

  const matchesPathPrefix = (path: string, prefix: string): boolean => {
    const p = path.toLowerCase();
    const pre = prefix.toLowerCase();
    if (!pre) return false;
    if (pre.endsWith('/')) return p.startsWith(pre);
    return p === pre || p.startsWith(`${pre}/`);
  };

  const contentReady = hasReadyMatch();
  const baseResult = {
    url,
    pathname,
    title,
    readyState,
    contentReady,
    hasBodyContent,
    visibleTextLength,
    hasVisibleMedia,
    isSkeletonOnly,
    redirectTargetUrl,
  };

  const CF_CHALLENGE_STRONG_SELECTOR = '#challenge-form, #challenge-running, #challenge-error-text';
  const challengeWindow = win as { _cf_chlOpt?: unknown; _cf_chl_opt?: unknown };
  const hasStrongCfChallenge = (): boolean => {
    if (challengeWindow._cf_chlOpt) return true;
    if (visibleText.includes('本网站使用安全服务防护恶意自动程序')) return true;
    if (doc.querySelector(CF_CHALLENGE_STRONG_SELECTOR)) return true;
    // Linux.do sets this flag even on public topics with a rendered first post.
    return Boolean(challengeWindow._cf_chl_opt) && !(linuxTopic && contentReady);
  };

  const titleHit = matchesAnyPattern(title, config.challengeTitlePatterns);
  if (titleHit || hasStrongCfChallenge()) {
    return {
      ...baseResult,
      gate: { kind: 'challenge', reason: titleHit ? `title:${titleHit}` : 'cf_interstitial' },
    };
  }

  if (!contentReady) {
    const html = doc.documentElement?.innerHTML || '';
    const htmlHit = matchesAnyPattern(html, config.challengeHtmlPatterns);
    if (htmlHit) {
      return { ...baseResult, gate: { kind: 'challenge', reason: `html:${htmlHit}` } };
    }
  }

  if (contentReady) {
    const overlaySelectors = [
      ...config.softModalCloseSelectors,
      ...config.softModalContainerSelectors,
    ];
    for (const sel of overlaySelectors) {
      try {
        const el = doc.querySelector(sel);
        if (el && !isElementHidden(el)) {
          return { ...baseResult, gate: { kind: 'soft_modal', reason: 'soft_modal_overlay' } };
        }
      } catch {
        // Ignore invalid selector
      }
    }
    return { ...baseResult, gate: null };
  }

  if (
    config.allowTransientWait &&
    config.transientPathPrefixes.some((prefix) => matchesPathPrefix(pathname, prefix))
  ) {
    return { ...baseResult, gate: { kind: 'transient_wait', reason: 'transient_redirect' } };
  }

  if (config.hardLoginPathPrefixes.some((prefix) => matchesPathPrefix(pathname, prefix))) {
    return { ...baseResult, gate: { kind: 'login_wall', reason: `path:${pathname}` } };
  }

  for (const sel of config.hardLoginSelectors) {
    try {
      const el = doc.querySelector(sel);
      if (el && !isElementHidden(el)) {
        return { ...baseResult, gate: { kind: 'login_wall', reason: `selector:${sel}` } };
      }
    } catch {
      // Ignore invalid selector
    }
  }

  for (const text of config.hardLoginTexts) {
    if (text && visibleText.includes(text)) {
      return { ...baseResult, gate: { kind: 'login_wall', reason: `text:${text}` } };
    }
  }

  return { ...baseResult, gate: null };
}

export function buildProbeScript(
  spec: SiteSpec,
  options?: { readonly allowTransientWait?: boolean },
): string {
  const capture = spec.capture;
  const gates = spec.gates;
  const config: ProbeScriptConfig = {
    specId: spec.id,
    readySelectors: capture?.readySelectors ?? [],
    minReadyTextLength: capture?.minReadyTextLength ?? 1,
    transientPathPrefixes: capture?.transientPathPrefixes ?? [],
    softModalCloseSelectors: gates?.softModalCloseSelectors ?? [],
    softModalContainerSelectors: gates?.softModalContainerSelectors ?? [],
    hardLoginPathPrefixes: Array.from(
      new Set([...DEFAULT_LOGIN_PATH_PREFIXES, ...(gates?.hardLoginPathPrefixes ?? [])]),
    ),
    hardLoginSelectors: gates?.hardLoginSelectors ?? [],
    hardLoginTexts: gates?.hardLoginTexts ?? [],
    challengeTitlePatterns: [
      ...DEFAULT_CHALLENGE_TITLE_PATTERNS,
      ...(gates?.challengeTitlePatterns ?? []),
    ],
    challengeHtmlPatterns: [
      ...DEFAULT_CHALLENGE_HTML_PATTERNS,
      ...(gates?.challengeHtmlPatterns ?? []),
    ],
    allowTransientWait: options?.allowTransientWait ?? false,
  };
  return `(${runPageProbe.toString()})(document, window, ${JSON.stringify(config)})`;
}
