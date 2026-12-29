import { session } from 'electron';
import { normalizeCookieDomain } from './browser-session-manager.js';
import { isSafeExternalUrl } from './capturer-security.js';
import { CLIP_PARTITION } from './clip-session.js';

const CF_RISK_COOKIE_NAME_RE = /^(?:cf_|__cf|_cf)/i;
const COOKIE_CONTROL_CHAR_RE = /[\t\r\n]/;

export function resolveCookieExportDomains(hostname: string): ReadonlySet<string> {
  const base = normalizeCookieDomain(hostname);
  if (!base) {
    return new Set();
  }
  if (base === 'youtube.com' || base === 'youtu.be' || base === 'youtube-nocookie.com') {
    return new Set(['youtube.com', 'google.com']);
  }
  if (base === 'b23.tv') {
    return new Set(['b23.tv', 'bilibili.com']);
  }
  return new Set([base]);
}

export async function getClipSessionCookieHeader(targetUrl: string): Promise<string> {
  if (!isSafeExternalUrl(targetUrl)) {
    return '';
  }
  const clipSes = session.fromPartition(CLIP_PARTITION);
  const cookies = await clipSes.cookies.get({ url: targetUrl }).catch(() => []);
  return cookies
    .filter((c) => Boolean(c.name))
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}

export async function exportClipSessionNetscapeCookies(targetUrl: string): Promise<string | null> {
  if (!isSafeExternalUrl(targetUrl)) {
    return null;
  }
  let hostname: string;
  try {
    hostname = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  const allowedDomains = resolveCookieExportDomains(hostname);
  if (allowedDomains.size === 0) {
    return null;
  }
  const clipSes = session.fromPartition(CLIP_PARTITION);
  const cookies = await clipSes.cookies.get({}).catch(() => []);
  const nowMs = Date.now();
  const lines: string[] = ['# Netscape HTTP Cookie File'];
  for (const c of cookies) {
    if (!c.name || !c.domain) continue;
    const cookiePath = c.path || '/';
    if (
      COOKIE_CONTROL_CHAR_RE.test(c.name) ||
      COOKIE_CONTROL_CHAR_RE.test(c.value) ||
      COOKIE_CONTROL_CHAR_RE.test(c.domain) ||
      COOKIE_CONTROL_CHAR_RE.test(cookiePath)
    ) {
      continue;
    }
    if (!allowedDomains.has(normalizeCookieDomain(c.domain))) continue;
    if (
      typeof c.expirationDate === 'number' &&
      Number.isFinite(c.expirationDate) &&
      c.expirationDate > 0 &&
      c.expirationDate * 1000 <= nowMs
    ) {
      continue;
    }
    const includeSubdomains = c.domain.startsWith('.') ? 'TRUE' : 'FALSE';
    const secure = c.secure ? 'TRUE' : 'FALSE';
    const expiry =
      typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate)
        ? String(Math.max(0, Math.floor(c.expirationDate)))
        : '0';
    lines.push(
      `${c.domain}\t${includeSubdomains}\t${cookiePath}\t${secure}\t${expiry}\t${c.name}\t${c.value}`,
    );
  }
  return lines.length > 1 ? `${lines.join('\n')}\n` : null;
}

/**
 * 仅清理指定域名的 Cloudflare 风控 Cookie（cf_clearance / __cf_bm / _cfuvid 等），
 * 不触碰登录态 Cookie。失配的通行证会让验证页即便点击通过也持续循环；
 * 清掉后可还原"干净会话"的挑战环境，让下一次人工点击或重载生效。
 */
export async function clearClipSessionRiskCookies(domainFilter: string): Promise<number> {
  const clipSes = session.fromPartition(CLIP_PARTITION);
  const normalizedDomain = domainFilter.trim().toLowerCase();
  if (!normalizedDomain) {
    return 0;
  }
  const cookies = await clipSes.cookies.get({});
  let removed = 0;
  for (const cookie of cookies) {
    const cookieDomain = (cookie.domain ?? '').replace(/^\./, '').toLowerCase();
    if (!cookieDomain) {
      continue;
    }
    if (cookieDomain !== normalizedDomain && !cookieDomain.endsWith(`.${normalizedDomain}`)) {
      continue;
    }
    if (!CF_RISK_COOKIE_NAME_RE.test(cookie.name)) {
      continue;
    }
    const protocol = cookie.secure ? 'https:' : 'http:';
    const cookieUrl = `${protocol}//${cookieDomain}${cookie.path || '/'}`;
    await clipSes.cookies.remove(cookieUrl, cookie.name).catch(() => undefined);
    removed++;
  }
  return removed;
}
