import { session } from 'electron';
import { CLIP_PARTITION } from './clip-session.js';

export interface BrowserCookieSiteSummary {
  readonly domain: string;
  readonly cookieCount: number;
}

const MULTI_PART_TLDS = new Set([
  'co.uk',
  'org.uk',
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'co.jp',
  'com.hk',
  'com.tw',
  'com.au',
]);

export function normalizeCookieDomain(rawDomain: string): string {
  const cleaned = rawDomain.trim().toLowerCase().replace(/^\.+/, '');
  if (!cleaned) {
    return '';
  }
  const parts = cleaned.split('.').filter(Boolean);
  if (parts.length <= 2) {
    return cleaned;
  }
  const lastTwo = `${parts[parts.length - 2] ?? ''}.${parts[parts.length - 1] ?? ''}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3] ?? ''}.${lastTwo}`;
  }
  return lastTwo;
}

function cookieUrlForRemoval(cookie: Electron.Cookie): string {
  const host = (cookie.domain ?? '').replace(/^\.+/, '');
  const protocol = cookie.secure ? 'https://' : 'http://';
  const path = cookie.path?.startsWith('/') ? cookie.path : '/';
  return `${protocol}${host}${path}`;
}

export async function listClipSessionCookieSites(): Promise<BrowserCookieSiteSummary[]> {
  const clipSes = session.fromPartition(CLIP_PARTITION);
  const cookies = await clipSes.cookies.get({});
  const counts = new Map<string, number>();
  for (const cookie of cookies) {
    const key = normalizeCookieDomain(cookie.domain ?? '');
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([domain, cookieCount]) => ({ domain, cookieCount }))
    .sort((a, b) => b.cookieCount - a.cookieCount || a.domain.localeCompare(b.domain));
}

export async function clearClipSessionCookies(domain?: string): Promise<number> {
  const clipSes = session.fromPartition(CLIP_PARTITION);
  const cookies = await clipSes.cookies.get({});
  const target = domain ? normalizeCookieDomain(domain) : '';
  if (!target) {
    await clipSes.clearStorageData({ storages: ['cookies'] });
    return cookies.length;
  }
  const matching = cookies.filter((c) => normalizeCookieDomain(c.domain ?? '') === target);
  let removed = 0;
  for (const cookie of matching) {
    try {
      await clipSes.cookies.remove(cookieUrlForRemoval(cookie), cookie.name);
      removed += 1;
    } catch {
      // Ignore cookies that cannot be removed individually
    }
  }
  return removed;
}
