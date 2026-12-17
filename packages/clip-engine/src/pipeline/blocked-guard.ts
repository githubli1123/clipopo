import type { CleanRequest, SiteSpec } from '@clipopo/shared';
import {
  DEFAULT_CHALLENGE_HTML_PATTERNS,
  DEFAULT_CHALLENGE_TITLE_PATTERNS,
  DEFAULT_LOGIN_BODY_TEXTS,
  isLoginLandingPath,
} from '@clipopo/site-specs';

function hasUsableContainer(doc: Document, selectors: readonly string[]): boolean {
  for (const selector of selectors) {
    if (!selector) continue;
    try {
      const el = doc.querySelector(selector);
      if (!el) continue;
      const textLen = (el.textContent ?? '').replace(/\s+/g, '').length;
      if (textLen > 0 || Boolean(el.querySelector('img, video, iframe, pre, table'))) {
        return true;
      }
    } catch {
      // Ignore invalid selector
    }
  }
  return false;
}

function matchesAnyPattern(text: string, patterns: readonly string[]): boolean {
  for (const pattern of patterns) {
    if (!pattern) continue;
    try {
      if (new RegExp(pattern, 'i').test(text)) {
        return true;
      }
    } catch {
      if (text.toLowerCase().includes(pattern.toLowerCase())) {
        return true;
      }
    }
  }
  return false;
}

export function detectBlockedClipRequest(
  url: URL,
  doc: Document,
  req: CleanRequest,
  captureSpec: SiteSpec | null,
): string | null {
  if (
    (captureSpec?.capture?.stateExtractorId && (req.mediaHints?.length ?? 0) > 0) ||
    Boolean(req.metaHints?.description?.trim())
  ) {
    return null;
  }

  const candidateSelectors = [
    ...(captureSpec?.clean?.contentSelector ? [captureSpec.clean.contentSelector] : []),
    ...(captureSpec?.capture?.readySelectors ?? []),
  ];
  if (hasUsableContainer(doc, candidateSelectors)) {
    return null;
  }

  const hasRedirectQuery =
    url.searchParams.has('redirectPath') ||
    url.searchParams.has('redirect_url') ||
    url.searchParams.has('next');
  const hasSiteLoginPrefixes =
    Boolean(captureSpec && captureSpec.id !== 'generic') &&
    (captureSpec?.gates?.hardLoginPathPrefixes?.length ?? 0) > 0;
  if (
    isLoginLandingPath(url.pathname, captureSpec?.gates?.hardLoginPathPrefixes) &&
    (hasRedirectQuery || hasSiteLoginPrefixes)
  ) {
    return '目标页面需要先登录，已中止保存登录页';
  }

  const bodyText = (doc.body?.textContent ?? '').replace(/\s+/g, ' ');
  if (captureSpec && captureSpec.id !== 'generic') {
    const loginTexts = new Set([
      ...DEFAULT_LOGIN_BODY_TEXTS,
      ...(captureSpec.gates?.hardLoginTexts ?? []),
    ]);
    for (const phrase of loginTexts) {
      if (phrase && bodyText.includes(phrase)) {
        return '目标页面被登录弹窗拦截，未获取到正文';
      }
    }
  }

  const challengeTitles = [
    ...new Set([
      ...DEFAULT_CHALLENGE_TITLE_PATTERNS,
      ...(captureSpec?.gates?.challengeTitlePatterns ?? []),
    ]),
  ];
  const challengeHtmls = [
    ...new Set([
      ...DEFAULT_CHALLENGE_HTML_PATTERNS,
      ...(captureSpec?.gates?.challengeHtmlPatterns ?? []),
    ]),
  ];
  const title = (doc.title || '').trim();
  if (matchesAnyPattern(title, challengeTitles) || matchesAnyPattern(req.html, challengeHtmls)) {
    return '目标页面处于安全验证拦截状态，未获取到正文';
  }

  return null;
}
