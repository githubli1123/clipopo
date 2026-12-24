const CHALLENGE_EXACT_TITLE_RE =
  /^(?:just a moment|请稍候…?|attention required[!:]?(?:\s*\|\s*cloudflare)?|请完成安全验证)\s*[.…!]*\s*$/i;

/**
 * 对「已采集 DOM」做挑战页签名检测（快照层硬闸）。
 * Cloudflare 2025+ 混淆拦截页的 id/class 全部随机化（如 `_e045efb4159f6f7274893e55`），
 * 无法依赖稳定选择器，因此只使用高精度签名：挑战页专属链接参数（utm_source=challenge）、
 * 内联挑战配置对象（_cf_chlOpt/_cf_chl_opt）、旧版表单（#challenge-form）与
 * CF 专属中文提示文案；标题仅在整句精确匹配时命中。
 * 普通页面的 JS Detections 脚本（cdn-cgi/challenge-platform）与内嵌 Turnstile
 * 组件（cf-turnstile）不属于挑战页，刻意不参与判定，避免误伤正常剪藏。
 */
export function detectChallengeSignature(rawHtml: string, title = ''): string | null {
  const html = typeof rawHtml === 'string' ? rawHtml : '';
  if (html.includes('utm_source=challenge')) return 'utm_source=challenge';
  if (/_cf_chl(?:Opt|_opt)/.test(html)) return '_cf_chlOpt';
  if (/id="challenge-form"/i.test(html)) return 'challenge-form';
  if (html.includes('本网站使用安全服务防护恶意自动程序')) return 'cf_interstitial_text';
  const trimmed = (title ?? '').trim();
  if (trimmed && CHALLENGE_EXACT_TITLE_RE.test(trimmed)) {
    return `title:${trimmed}`;
  }
  return null;
}
