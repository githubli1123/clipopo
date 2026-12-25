import type { LoggerPort } from '@clipopo/core';
import { throwAppError } from '@clipopo/shared';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import { BrowserWindow, session } from 'electron';
import type { BrowserTabService } from '../browser/browser-tab-service.js';
import { isSafeExternalUrl } from './capturer-security.js';
import { CLIP_PARTITION, ensureClipSession } from './clip-session.js';
import { applyClipUserAgent } from './clip-ua.js';
import { installCaptureNavigationGuard } from './navigation-guard.js';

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

let activeBrowserWindow: BrowserWindow | null = null;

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

/**
 * 设置页「打开内置浏览器」入口：升级为 ekko 式多标签浏览器窗口。
 * 会话仍是 persist:webclip（与采集共享登录态与 cf_clearance）。
 */
export async function openClipSessionBrowserWindow(
  rawUrl: string,
  logger: LoggerPort,
  tabService?: BrowserTabService,
): Promise<void> {
  const trimmed = rawUrl.trim();
  if (!isSafeExternalUrl(trimmed)) {
    throwAppError('INVALID_INPUT', '仅支持打开 http/https 链接', { retryable: false });
  }
  if (tabService) {
    ensureClipSession(logger);
    tabService.openTab(trimmed);
    return;
  }
  // 兜底：测试或未接线路径走原单窗口行为
  ensureClipSession(logger);
  if (activeBrowserWindow && !activeBrowserWindow.isDestroyed()) {
    activeBrowserWindow.show();
    activeBrowserWindow.focus();
    applyClipUserAgent(activeBrowserWindow.webContents, trimmed, getDefaultSiteSpecs());
    await activeBrowserWindow.loadURL(trimmed).catch((error: unknown) => {
      logger.warn('browser window loadURL warning', { url: trimmed, error });
    });
    return;
  }

  const win = new BrowserWindow({
    width: 1120,
    height: 760,
    show: true,
    title: '内置浏览器（登录或完成验证后关闭即可）— Clipopo',
    webPreferences: {
      partition: CLIP_PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  installCaptureNavigationGuard(win.webContents, logger, {
    allowSafePopups: true,
    partition: CLIP_PARTITION,
  });
  activeBrowserWindow = win;
  win.on('closed', () => {
    if (activeBrowserWindow === win) {
      activeBrowserWindow = null;
    }
  });
  applyClipUserAgent(win.webContents, trimmed, getDefaultSiteSpecs());
  await win.loadURL(trimmed).catch((error: unknown) => {
    logger.warn('browser window loadURL warning', { url: trimmed, error });
  });
}
