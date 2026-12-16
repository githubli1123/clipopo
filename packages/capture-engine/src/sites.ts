import type { CaptureOptions } from './types.js';

export type ScrollPreset = 'article_long' | 'gallery_light' | 'default';
export type StateExtractorId = 'xiaohongshu';

export interface SiteCaptureSpec {
  readonly id: string;
  readonly label: string;
  readonly hostPatterns: readonly string[];
  readonly readySelectors: readonly string[];
  readonly minReadyTextLength?: number;
  readonly transientPathPrefixes?: readonly string[];
  readonly transientGraceMs?: number;
  readonly softModalCloseSelectors?: readonly string[];
  readonly softModalContainerSelectors?: readonly string[];
  readonly hardLoginPathPrefixes?: readonly string[];
  readonly hardLoginSelectors?: readonly string[];
  readonly hardLoginTexts?: readonly string[];
  readonly challengeTitlePatterns?: readonly string[];
  readonly challengeHtmlPatterns?: readonly string[];
  readonly scrollPreset: ScrollPreset;
  readonly stateExtractorId?: StateExtractorId;
}

export const DEFAULT_CHALLENGE_TITLE_PATTERNS: readonly string[] = [
  '请稍候',
  '安全验证',
  'Attention Required',
  'Just a moment',
  '请完成安全验证',
];

export const DEFAULT_CHALLENGE_HTML_PATTERNS: readonly string[] = [
  'challenge-platform',
  'cdn-cgi/chl',
  'cf-turnstile',
  'cf-chl',
];

export const BUILTIN_SITE_CAPTURE_SPECS: readonly SiteCaptureSpec[] = [
  {
    id: 'xiaohongshu',
    label: '小红书',
    hostPatterns: ['xiaohongshu.com', '*.xiaohongshu.com', 'xhslink.com', '*.xhslink.com'],
    readySelectors: ['#noteContainer', '.note-container'],
    minReadyTextLength: 1,
    transientPathPrefixes: ['/login', '/discovery/item/'],
    transientGraceMs: 8000,
    softModalCloseSelectors: [
      '.login-modal .icon-btn-wrapper',
      '.login-modal .close-button',
      '[class*="login-modal"] [class*="close"]',
    ],
    softModalContainerSelectors: ['.login-modal', '.reds-mask', '[class*="login-modal"]'],
    hardLoginPathPrefixes: ['/login'],
    hardLoginSelectors: ['.login-container'],
    hardLoginTexts: ['小红书如何扫码', '手机号登录'],
    scrollPreset: 'gallery_light',
    stateExtractorId: 'xiaohongshu',
  },
  {
    id: 'weixin',
    label: '微信公众号',
    hostPatterns: ['mp.weixin.qq.com'],
    readySelectors: ['#js_content'],
    minReadyTextLength: 1,
    challengeTitlePatterns: ['环境异常', '请输入验证码'],
    challengeHtmlPatterns: ['weui-msg__title.*环境异常', 'js_verify'],
    scrollPreset: 'article_long',
  },
  {
    id: 'zhihu',
    label: '知乎',
    hostPatterns: ['zhuanlan.zhihu.com', 'www.zhihu.com', 'zhihu.com'],
    readySelectors: ['.Post-RichTextContainer', '.RichContent-inner'],
    minReadyTextLength: 1,
    softModalCloseSelectors: ['.Modal-closeButton'],
    softModalContainerSelectors: ['.Modal-wrapper', '.signFlowModal'],
    hardLoginPathPrefixes: ['/signin'],
    scrollPreset: 'article_long',
  },
  {
    id: 'generic',
    label: '网页',
    hostPatterns: ['*'],
    readySelectors: ['article', 'main', '[role="main"]'],
    minReadyTextLength: 40,
    scrollPreset: 'default',
  },
];

function hostMatchesPattern(hostname: string, pattern: string): boolean {
  const normalizedPattern = pattern.trim().toLowerCase();
  if (!normalizedPattern) return false;
  if (normalizedPattern === '*') return true;
  if (normalizedPattern.startsWith('*.')) {
    const suffix = normalizedPattern.slice(2);
    return hostname === suffix || hostname.endsWith(`.${suffix}`);
  }
  return hostname === normalizedPattern;
}

export function resolveSiteCaptureSpec(
  rawUrl: string,
  specs: readonly SiteCaptureSpec[] = BUILTIN_SITE_CAPTURE_SPECS,
): SiteCaptureSpec {
  const fallback = specs[specs.length - 1] ?? BUILTIN_SITE_CAPTURE_SPECS[3]!;
  let hostname = '';
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return fallback;
  }

  for (const spec of specs) {
    if (spec.id === 'generic') {
      continue;
    }
    if (spec.hostPatterns.some((pattern) => hostMatchesPattern(hostname, pattern))) {
      return spec;
    }
  }
  return specs.find((s) => s.id === 'generic') ?? fallback;
}

export function scrollOptionsForPreset(preset: ScrollPreset): Partial<CaptureOptions> {
  switch (preset) {
    case 'article_long':
      return {
        lazyScroll: true,
        scrollStepPx: 800,
        scrollDelayMs: 120,
        maxScrollSteps: 60,
        settleMs: 600,
      };
    case 'gallery_light':
      return {
        lazyScroll: true,
        scrollStepPx: 600,
        scrollDelayMs: 80,
        maxScrollSteps: 4,
        settleMs: 300,
      };
    case 'default':
      return {
        lazyScroll: true,
        scrollStepPx: 800,
        scrollDelayMs: 100,
        maxScrollSteps: 25,
        settleMs: 400,
      };
  }
}
