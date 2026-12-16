import type { CleanRequest } from '@clipopo/shared';
import type { SiteAdapter } from '../types.js';

const CHALLENGE_TITLE_RE =
  /请稍候|安全验证|Attention Required|Just a moment|请完成安全验证|环境异常/i;
const CHALLENGE_HTML_RE = /challenge-platform|cdn-cgi\/chl|cf-turnstile/i;
const LOGIN_PATH_RE = /^\/(?:login|signin|passport)(?:\/|$)/i;
const LOGIN_GATE_HOST_RE = /(?:^|\.)(xiaohongshu\.com|zhihu\.com)$/i;
const LOGIN_BODY_TEXTS = ['小红书如何扫码', '手机号登录', '扫码登录'] as const;

function hasUsableContainer(doc: Document, selector?: string): boolean {
  if (!selector) return false;
  try {
    const el = doc.querySelector(selector);
    if (!el) return false;
    const textLen = (el.textContent ?? '').replace(/\s+/g, '').length;
    return textLen > 0 || Boolean(el.querySelector('img, video, iframe, pre, table'));
  } catch {
    return false;
  }
}

export function detectBlockedClipRequest(
  url: URL,
  doc: Document,
  req: CleanRequest,
  matchedAdapter: SiteAdapter | null,
): string | null {
  if (
    req.mediaHints?.some((h) => h.provider === 'xiaohongshu') ||
    Boolean(req.metaHints?.description?.trim())
  ) {
    return null;
  }

  const adapterHasContent = hasUsableContainer(doc, matchedAdapter?.contentSelector);
  if (adapterHasContent) {
    return null;
  }

  if (
    LOGIN_PATH_RE.test(url.pathname) &&
    (url.searchParams.has('redirectPath') ||
      url.searchParams.has('redirect_url') ||
      url.searchParams.has('next') ||
      LOGIN_GATE_HOST_RE.test(url.hostname))
  ) {
    return '目标页面需要先登录，已中止保存登录页';
  }

  const bodyText = (doc.body?.textContent ?? '').replace(/\s+/g, ' ');
  if (matchedAdapter && LOGIN_BODY_TEXTS.some((phrase) => bodyText.includes(phrase))) {
    return '目标页面被登录弹窗拦截，未获取到正文';
  }

  const title = (doc.title || '').trim();
  if (CHALLENGE_TITLE_RE.test(title) || CHALLENGE_HTML_RE.test(req.html)) {
    return '目标页面处于安全验证拦截状态，未获取到正文';
  }

  return null;
}
