import { ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { useState, type JSX } from 'react';
import { useBrowserSession } from '../../hooks/useBrowserSession.js';

const QUICK_SITES: readonly {
  readonly label: string;
  readonly domain: string;
  readonly url: string;
}[] = [
  { label: '哔哩哔哩', domain: 'bilibili.com', url: 'https://www.bilibili.com' },
  { label: 'YouTube', domain: 'youtube.com', url: 'https://www.youtube.com' },
  { label: '抖音', domain: 'douyin.com', url: 'https://www.douyin.com' },
  { label: '小红书', domain: 'xiaohongshu.com', url: 'https://www.xiaohongshu.com' },
];

export function BrowserSettingsSection(): JSX.Element {
  const browser = useBrowserSession();
  const [customUrl, setCustomUrl] = useState('');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="settings-card">
        <div className="settings-card-title">快捷打开内置浏览器（登录或过安全验证）</div>
        <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 10, lineHeight: 1.5 }}>
          登录态、人机验证凭证（如 Cloudflare <code>cf_clearance</code>）与访客风控 Cookie
          均保存在独立的内置浏览器分区中，图文与视频剪藏共享。
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          {QUICK_SITES.map((site) => {
            const matched = browser.sites.find((s) => s.domain === site.domain);
            return (
              <button
                key={site.domain}
                type="button"
                className="pill-btn"
                disabled={browser.busy}
                onClick={() => void browser.openBrowser(site.url)}
              >
                <ExternalLink size={12} />
                <span>{site.label}</span>
                {matched ? (
                  <span className="profile-badge">{String(matched.cookieCount)}</span>
                ) : null}
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="settings-input"
            type="text"
            style={{ flex: 1 }}
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder="输入任意站点网址，如 v2ex.com / linux.do"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && customUrl.trim()) {
                void browser.openBrowser(customUrl);
              }
            }}
          />
          <button
            type="button"
            className="primary-btn"
            disabled={browser.busy || !customUrl.trim()}
            onClick={() => void browser.openBrowser(customUrl)}
          >
            打开浏览器
          </button>
        </div>
      </div>

      <div className="settings-card">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 10,
          }}
        >
          <div className="settings-card-title" style={{ margin: 0 }}>
            已保存的站点 Cookie（{String(browser.sites.length)} 个域名）
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="pill-btn"
              disabled={browser.busy}
              onClick={() => void browser.refreshSites()}
            >
              <RefreshCw size={12} />
              <span>刷新</span>
            </button>
            <button
              type="button"
              className="pill-btn"
              disabled={browser.busy || browser.sites.length === 0}
              onClick={() => void browser.clearAll()}
            >
              <Trash2 size={12} />
              <span>清空全部</span>
            </button>
          </div>
        </div>

        {browser.loading ? (
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>正在读取 Cookie 列表...</div>
        ) : browser.sites.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            当前内置浏览器暂无已保存的站点 Cookie。
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {browser.sites.map((site) => (
              <div
                key={site.domain}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span style={{ fontWeight: 600 }}>{site.domain}</span>
                  <span style={{ color: 'var(--muted)' }}>{String(site.cookieCount)} 条</span>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="pill-btn"
                    disabled={browser.busy}
                    onClick={() => void browser.openBrowser(`https://${site.domain}`)}
                  >
                    打开
                  </button>
                  <button
                    type="button"
                    className="pill-btn"
                    disabled={browser.busy}
                    onClick={() => void browser.clearDomain(site.domain)}
                  >
                    清除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {browser.error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{browser.error}</div>}
      {browser.notice && (
        <div style={{ color: 'var(--success)', fontSize: 12 }}>{browser.notice}</div>
      )}
    </div>
  );
}
