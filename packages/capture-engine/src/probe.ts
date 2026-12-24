import type { SiteSpec } from '@clipopo/shared';
import {
  DEFAULT_CHALLENGE_HTML_PATTERNS,
  DEFAULT_CHALLENGE_TITLE_PATTERNS,
} from '@clipopo/site-specs';

export type PageGateKind = 'transient_wait' | 'soft_modal' | 'login_wall' | 'challenge';

export interface PageProbeResult {
  readonly url: string;
  readonly pathname: string;
  readonly title: string;
  readonly readyState: string;
  readonly contentReady: boolean;
  readonly hasBodyContent: boolean;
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
  getComputedStyle?(el: Element): { readonly display?: string };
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

export interface DismissModalConfig {
  readonly closeSelectors: readonly string[];
  readonly containerSelectors: readonly string[];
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

  const bodyText = (doc.body?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const hasBodyContent = Boolean(doc.body && (doc.body.children.length > 0 || bodyText.length > 0));

  const isVisible = (el: Element): boolean => {
    if (typeof win.getComputedStyle !== 'function') {
      const inline = (el.getAttribute('style') || '').toLowerCase();
      return !/display\s*:\s*none/.test(inline);
    }
    return win.getComputedStyle(el).display !== 'none';
  };

  const hasReadyMatch = (): boolean => {
    for (const sel of config.readySelectors) {
      let el: Element | null;
      try {
        el = doc.querySelector(sel);
      } catch {
        el = null;
      }
      if (!el) continue;
      const textLen = (el.textContent ?? '').replace(/\s+/g, '').length;
      if (textLen >= config.minReadyTextLength) return true;
      if (el.querySelector('img, video, iframe, pre, table')) return true;
    }
    if (config.specId === 'generic') {
      return readyState === 'complete' && bodyText.length >= 80;
    }
    return false;
  };

  const matchesAnyPattern = (text: string, patterns: readonly string[]): string | null => {
    for (const pat of patterns) {
      if (!pat) continue;
      try {
        if (new RegExp(pat, 'i').test(text)) {
          return pat;
        }
      } catch {
        if (text.toLowerCase().includes(pat.toLowerCase())) {
          return pat;
        }
      }
    }
    return null;
  };

  const contentReady = hasReadyMatch();

  // Cloudflare 拦截页强特征：这些元素/对象只存在于人机校验与拦截页本身。
  // 普通页面内嵌的 Turnstile 组件（.cf-turnstile）属于弱特征，不参与强判定，
  // 避免把带验证组件的正常页面误判为拦截页。
  const CF_CHALLENGE_STRONG_SELECTOR = '#challenge-form, #challenge-running, #challenge-error-text';
  const challengeWindow = win as { _cf_chlOpt?: unknown; _cf_chl_opt?: unknown };
  const hasStrongCfChallenge = (): boolean => {
    if (challengeWindow._cf_chlOpt || challengeWindow._cf_chl_opt) {
      return true;
    }
    if (bodyText.includes('本网站使用安全服务防护恶意自动程序')) {
      return true;
    }
    try {
      return Boolean(doc.querySelector(CF_CHALLENGE_STRONG_SELECTOR));
    } catch {
      return false;
    }
  };

  // 挑战检测必须先于 contentReady 判定：拦截页自带大段提示文字，
  // generic 规格会误判 contentReady，把拦截页当正文采集。
  const titleHit = matchesAnyPattern(title, config.challengeTitlePatterns);
  if (titleHit || hasStrongCfChallenge()) {
    return {
      url,
      pathname,
      title,
      readyState,
      contentReady,
      hasBodyContent,
      redirectTargetUrl,
      gate: {
        kind: 'challenge',
        reason: titleHit ? `title:${titleHit}` : 'cf_interstitial',
      },
    };
  }

  if (!contentReady) {
    const html = doc.documentElement?.innerHTML || '';
    const htmlHit = matchesAnyPattern(html, config.challengeHtmlPatterns);
    if (htmlHit) {
      return {
        url,
        pathname,
        title,
        readyState,
        contentReady,
        hasBodyContent,
        redirectTargetUrl,
        gate: { kind: 'challenge', reason: `html:${htmlHit}` },
      };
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
        if (el && isVisible(el)) {
          return {
            url,
            pathname,
            title,
            readyState,
            contentReady,
            hasBodyContent,
            redirectTargetUrl,
            gate: { kind: 'soft_modal', reason: 'soft_modal_overlay' },
          };
        }
      } catch {
        // Ignore invalid selector
      }
    }
    return {
      url,
      pathname,
      title,
      readyState,
      contentReady,
      hasBodyContent,
      redirectTargetUrl,
      gate: null,
    };
  }

  if (
    config.allowTransientWait &&
    config.transientPathPrefixes.some((prefix) => pathname.startsWith(prefix))
  ) {
    return {
      url,
      pathname,
      title,
      readyState,
      contentReady,
      hasBodyContent,
      redirectTargetUrl,
      gate: { kind: 'transient_wait', reason: 'transient_redirect' },
    };
  }

  if (config.hardLoginPathPrefixes.some((prefix) => pathname.startsWith(prefix))) {
    return {
      url,
      pathname,
      title,
      readyState,
      contentReady,
      hasBodyContent,
      redirectTargetUrl,
      gate: { kind: 'login_wall', reason: `path:${pathname}` },
    };
  }

  for (const sel of config.hardLoginSelectors) {
    try {
      const el = doc.querySelector(sel);
      if (el && isVisible(el)) {
        return {
          url,
          pathname,
          title,
          readyState,
          contentReady,
          hasBodyContent,
          redirectTargetUrl,
          gate: { kind: 'login_wall', reason: `selector:${sel}` },
        };
      }
    } catch {
      // Ignore invalid selector
    }
  }

  for (const text of config.hardLoginTexts) {
    if (text && bodyText.includes(text)) {
      return {
        url,
        pathname,
        title,
        readyState,
        contentReady,
        hasBodyContent,
        redirectTargetUrl,
        gate: { kind: 'login_wall', reason: `text:${text}` },
      };
    }
  }

  return {
    url,
    pathname,
    title,
    readyState,
    contentReady,
    hasBodyContent,
    redirectTargetUrl,
    gate: null,
  };
}

export function runDismissSoftModals(doc: Document, config: DismissModalConfig): number {
  let dismissed = 0;
  for (const sel of config.closeSelectors) {
    try {
      for (const el of Array.from(doc.querySelectorAll(sel))) {
        const clickable = el as { click?: () => void };
        if (typeof clickable.click === 'function') {
          clickable.click();
          dismissed++;
        }
      }
    } catch {
      // Ignore selector error
    }
  }

  for (const sel of config.containerSelectors) {
    try {
      for (const el of Array.from(doc.querySelectorAll(sel))) {
        el.remove();
        dismissed++;
      }
    } catch {
      // Ignore selector error
    }
  }

  const body = doc.body as { style?: { overflow?: string } } | null;
  if (body?.style && body.style.overflow === 'hidden') {
    body.style.overflow = '';
  }
  return dismissed;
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
    hardLoginPathPrefixes: gates?.hardLoginPathPrefixes ?? [],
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

export function buildDismissModalScript(spec: SiteSpec): string {
  const config: DismissModalConfig = {
    closeSelectors: spec.gates?.softModalCloseSelectors ?? [],
    containerSelectors: spec.gates?.softModalContainerSelectors ?? [],
  };
  return `(${runDismissSoftModals.toString()})(document, ${JSON.stringify(config)})`;
}
