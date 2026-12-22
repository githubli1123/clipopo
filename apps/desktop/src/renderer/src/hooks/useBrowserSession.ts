import { useCallback, useEffect, useState } from 'react';
import type { BrowserCookieSite } from '../../../shared/ipc.js';
import { requireBridge } from './clipopoAppActions.js';

export interface BrowserSessionState {
  readonly sites: readonly BrowserCookieSite[];
  readonly loading: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly notice: string | null;
  readonly refreshSites: () => Promise<void>;
  readonly openBrowser: (url: string) => Promise<void>;
  readonly clearDomain: (domain: string) => Promise<void>;
  readonly clearAll: () => Promise<void>;
}

export function useBrowserSession(): BrowserSessionState {
  const [sites, setSites] = useState<BrowserCookieSite[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshSites = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const res = await requireBridge().listBrowserCookieSites();
      if (res.ok) {
        setSites(res.value);
      } else {
        setError(res.error.message);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '读取站点 Cookie 失败');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const bridge = window.clipopoBridge;
    if (!bridge) {
      setLoading(false);
      return undefined;
    }
    void bridge
      .listBrowserCookieSites()
      .then((res) => {
        if (cancelled) return;
        if (res.ok) {
          setSites(res.value);
        } else {
          setError(res.error.message);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '读取站点 Cookie 失败');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const openBrowser = useCallback(async (rawUrl: string): Promise<void> => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await requireBridge().openBrowserWindow({ url: normalized });
      if (!res.ok) {
        setError(res.error.message);
      } else {
        setNotice('已打开内置浏览器窗口，完成登录或验证后关闭窗口再点「刷新」');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '打开内置浏览器失败');
    } finally {
      setBusy(false);
    }
  }, []);

  const clearDomain = useCallback(
    async (domain: string): Promise<void> => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const res = await requireBridge().clearBrowserCookies({ domain });
        if (!res.ok) {
          setError(res.error.message);
          return;
        }
        setNotice(`已清除 ${domain} 的 ${String(res.value.removedCount)} 条 Cookie`);
        await refreshSites();
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : '清除站点 Cookie 失败');
      } finally {
        setBusy(false);
      }
    },
    [refreshSites],
  );

  const clearAll = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await requireBridge().clearBrowserCookies({});
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setNotice(`已清空全部 Cookie（共 ${String(res.value.removedCount)} 条）`);
      await refreshSites();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '清空 Cookie 失败');
    } finally {
      setBusy(false);
    }
  }, [refreshSites]);

  return {
    sites,
    loading,
    busy,
    error,
    notice,
    refreshSites,
    openBrowser,
    clearDomain,
    clearAll,
  };
}
