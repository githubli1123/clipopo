import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyClipUserAgent,
  formatChromeClipUserAgent,
  formatNativeClipUserAgent,
  isRuntimeNativeUaHost,
  markHostNativeUa,
  normalizeUaHostKey,
  resetRuntimeNativeUaHosts,
  resolveClipUaMode,
} from './clip-ua.js';

const SAMPLE_ELECTRON_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @clipopo/desktop/0.0.0 Chrome/145.0.7632.0 Electron/45.6.1 Safari/537.36';

const CLEAN_NATIVE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.7632.0 Electron/45.6.1 Safari/537.36';

const CLEAN_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';

vi.mock('electron', () => ({
  app: {
    userAgentFallback:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @clipopo/desktop/0.0.0 Chrome/145.0.7632.0 Electron/45.6.1 Safari/537.36',
  },
  session: {
    defaultSession: {
      getUserAgent: () =>
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @clipopo/desktop/0.0.0 Chrome/145.0.7632.0 Electron/45.6.1 Safari/537.36',
    },
  },
}));

describe('clip-ua strategy', () => {
  beforeEach(() => {
    resetRuntimeNativeUaHosts();
  });

  it('formats native UA by stripping only Clipopo tokens and preserving Electron', () => {
    expect(formatNativeClipUserAgent(SAMPLE_ELECTRON_UA)).toBe(CLEAN_NATIVE_UA);
    expect(formatNativeClipUserAgent('', '145.0.7632.0', '45.6.1')).toBe(CLEAN_NATIVE_UA);
  });

  it('formats chrome UA with Chromium UA Reduction and without Electron/Clipopo tokens', () => {
    expect(formatChromeClipUserAgent(SAMPLE_ELECTRON_UA)).toBe(CLEAN_CHROME_UA);
    expect(formatChromeClipUserAgent('', '145.0.7632.0')).toBe(CLEAN_CHROME_UA);
  });

  it('normalizes subdomains and URLs to registrable host keys', () => {
    expect(normalizeUaHostKey('https://www.v2ex.com/t/1262135')).toBe('v2ex.com');
    expect(normalizeUaHostKey('v2ex.com')).toBe('v2ex.com');
    expect(normalizeUaHostKey('https://www.zhihu.com/question/123')).toBe('zhihu.com');
    expect(normalizeUaHostKey('news.bbc.co.uk')).toBe('bbc.co.uk');
  });

  it('resolves chrome mode by default for zhihu/generic and native mode for v2ex or escalated hosts', () => {
    expect(resolveClipUaMode('https://www.zhihu.com/question/1915434900963698076/answer/123')).toBe(
      'chrome',
    );
    expect(resolveClipUaMode('https://example.com/post/1')).toBe('chrome');
    expect(resolveClipUaMode('https://www.v2ex.com/t/1262135')).toBe('native');

    markHostNativeUa('https://sub.example.com/challenge');
    expect(isRuntimeNativeUaHost('example.com')).toBe(true);
    expect(resolveClipUaMode('https://other.example.com/post/2')).toBe('native');
  });

  it('applies UA only when current WebContents UA differs from target mode', () => {
    const setUserAgent = vi.fn();
    let currentUa = CLEAN_NATIVE_UA;
    const wc = {
      getUserAgent: () => currentUa,
      setUserAgent: (next: string) => {
        setUserAgent(next);
        currentUa = next;
      },
    };

    // Target is v2ex (native) and current UA already matches -> zero setUserAgent calls
    expect(applyClipUserAgent(wc, 'https://www.v2ex.com/t/1262135')).toEqual({
      mode: 'native',
      changed: false,
    });
    expect(setUserAgent).not.toHaveBeenCalled();

    // Target is zhihu (chrome) -> switches to reduced Chrome UA
    expect(applyClipUserAgent(wc, 'https://www.zhihu.com/question/123')).toEqual({
      mode: 'chrome',
      changed: true,
    });
    expect(setUserAgent).toHaveBeenCalledWith(CLEAN_CHROME_UA);

    // Escalate zhihu host at runtime -> switches back to native UA
    markHostNativeUa('www.zhihu.com');
    expect(applyClipUserAgent(wc, 'https://www.zhihu.com/question/123')).toEqual({
      mode: 'native',
      changed: true,
    });
    expect(setUserAgent).toHaveBeenLastCalledWith(CLEAN_NATIVE_UA);
  });
});
