import type { CaptureUaMode, SiteSpec } from '@clipopo/shared';
import { getDefaultSiteSpecs, matchSiteSpecForCapture } from '@clipopo/site-specs';
import { app, session, type WebContents } from 'electron';

const DEFAULT_CHROME_FALLBACK = '136.0.0.0';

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

const runtimeNativeUaHosts = new Set<string>();
let fallbackInitialized = false;

function stripClipopoTokens(rawUa: string): string {
  return rawUa
    .replace(/\s+@?clipopo(?:\/[^\s]+)?/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function majorVersionOf(rawVersion: string | undefined): string {
  const match = /^(\d+)/.exec((rawVersion ?? '').trim());
  return match?.[1] ?? '136';
}

function readRuntimeDefaultUserAgent(): string {
  try {
    const appFallback = app?.userAgentFallback;
    if (typeof appFallback === 'string' && appFallback.trim()) {
      return appFallback;
    }
  } catch {
    // Ignore when Electron app is unavailable in unit tests
  }
  try {
    return session?.defaultSession?.getUserAgent?.() ?? '';
  } catch {
    return '';
  }
}

/**
 * 原生模式 UA（给 Cloudflare 等校对 Sec-CH-UA 的站点）：
 * 仅剥离 Clipopo 自身 app token，保留 Chrome + Electron 原始标识，
 * 使 UA 与底层 Client Hints（Sec-CH-UA: Chromium）完全自洽。
 */
export function formatNativeClipUserAgent(
  rawUa: string,
  chromeVersion = process.versions.chrome || DEFAULT_CHROME_FALLBACK,
  electronVersion = process.versions.electron ?? '0',
): string {
  const cleaned = stripClipopoTokens(rawUa);
  if (cleaned) {
    return cleaned;
  }
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Electron/${electronVersion} Safari/537.36`;
}

/**
 * 浏览器伪装模式 UA（默认档，覆盖知乎、小红书等国内自研风控站点）：
 * 剥离 Clipopo 与 Electron 标识，并按 Chromium UA Reduction 规范
 * 将版本号收敛为标准桌面 Chrome 格式 `Chrome/<MAJOR>.0.0.0`。
 */
export function formatChromeClipUserAgent(
  rawUa: string,
  chromeVersion = process.versions.chrome || DEFAULT_CHROME_FALLBACK,
): string {
  const cleaned = stripClipopoTokens(rawUa)
    .replace(/\s+Electron\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned && /Chrome\/\d+/i.test(cleaned)) {
    return cleaned.replace(/\bChrome\/(\d+)(?:\.\d+){1,3}\b/i, 'Chrome/$1.0.0.0');
  }

  const major = majorVersionOf(chromeVersion);
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/**
 * 归一化主机名至可注册主域，使 `v2ex.com` 与 `www.v2ex.com` 等子域共享同一档 UA。
 */
export function normalizeUaHostKey(rawHostOrUrl: string): string {
  let candidate = rawHostOrUrl.trim().toLowerCase();
  if (!candidate) {
    return '';
  }
  if (candidate.includes('://')) {
    try {
      candidate = new URL(candidate).hostname.toLowerCase();
    } catch {
      return '';
    }
  }
  const cleaned = candidate.replace(/^\.+|\.+$/g, '');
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

export function markHostNativeUa(hostOrUrl: string): void {
  const key = normalizeUaHostKey(hostOrUrl);
  if (key) {
    runtimeNativeUaHosts.add(key);
  }
}

export function isRuntimeNativeUaHost(hostOrUrl: string): boolean {
  const key = normalizeUaHostKey(hostOrUrl);
  return key.length > 0 && runtimeNativeUaHosts.has(key);
}

export function resetRuntimeNativeUaHosts(): void {
  runtimeNativeUaHosts.clear();
}

export function resolveClipUaMode(url: string, siteSpecs?: readonly SiteSpec[]): CaptureUaMode {
  if (isRuntimeNativeUaHost(url)) {
    return 'native';
  }
  const specs = siteSpecs && siteSpecs.length > 0 ? siteSpecs : getDefaultSiteSpecs();
  return matchSiteSpecForCapture(url, specs).capture?.uaMode ?? 'chrome';
}

/**
 * 在应用启动及会话初始化时清洗全局 Electron `app.userAgentFallback`：
 * 剥离 `@clipopo/desktop/...` 字样但保留原生 Electron UA。
 * 这样处于 `native` 档的窗口无需调用 `setUserAgent` 即可发出干净、自洽的原生请求。
 */
export function initClipUserAgentFallback(): void {
  if (fallbackInitialized) {
    return;
  }
  fallbackInitialized = true;
  try {
    if (!app || typeof app.userAgentFallback !== 'string') {
      return;
    }
    const current = app.userAgentFallback;
    if (!current.trim()) {
      return;
    }
    const cleaned = formatNativeClipUserAgent(current);
    if (cleaned !== current) {
      app.userAgentFallback = cleaned;
    }
  } catch {
    // Ignore if Electron app lifecycle is not ready in unit tests
  }
}

export function resolveClipUserAgent(mode: CaptureUaMode, rawUa?: string): string {
  const base = rawUa ?? readRuntimeDefaultUserAgent();
  return mode === 'native' ? formatNativeClipUserAgent(base) : formatChromeClipUserAgent(base);
}

export function applyClipUserAgent(
  webContents: Pick<WebContents, 'getUserAgent' | 'setUserAgent'>,
  url: string,
  siteSpecs?: readonly SiteSpec[],
): { readonly mode: CaptureUaMode; readonly changed: boolean } {
  const mode = resolveClipUaMode(url, siteSpecs);
  const desired = resolveClipUserAgent(mode);
  const current = webContents.getUserAgent();
  if (current === desired) {
    return { mode, changed: false };
  }
  webContents.setUserAgent(desired);
  return { mode, changed: true };
}
