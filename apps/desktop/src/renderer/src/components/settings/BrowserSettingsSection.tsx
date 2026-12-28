import { ArrowSquareOutIcon, ArrowsClockwiseIcon, TrashIcon } from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import { useBrowserSession } from '../../hooks/useBrowserSession.js';
import { Button } from '../ui/index.js';
import styles from './SettingsShared.module.css';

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
    <div className={styles.stack}>
      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>快捷打开内置浏览器</h3>
        <div className={styles.cardPadded}>
          <div className={styles.mutedText}>
            登录态、人机验证凭证与访客 Cookie 保存在独立的内置浏览器分区中，图文与视频剪藏共享。
          </div>
          <div className={styles.inlineRow}>
            {QUICK_SITES.map((site) => {
              const matched = browser.sites.find((s) => s.domain === site.domain);
              return (
                <Button
                  key={site.domain}
                  icon={ArrowSquareOutIcon}
                  disabled={browser.busy}
                  onClick={() => void browser.openBrowser(site.url)}
                >
                  {site.label}
                  {matched ? ` (${String(matched.cookieCount)})` : ''}
                </Button>
              );
            })}
          </div>
          <div className={styles.inlineRow}>
            <input
              aria-label="自定义站点网址"
              className={`${styles.input} ${styles.inputGrow}`}
              type="text"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="输入任意站点网址，如 v2ex.com / linux.do"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter' && customUrl.trim()) {
                  void browser.openBrowser(customUrl);
                }
              }}
            />
            <Button
              variant="primary"
              disabled={browser.busy || !customUrl.trim()}
              onClick={() => void browser.openBrowser(customUrl)}
            >
              打开浏览器
            </Button>
          </div>
        </div>
      </section>

      <section className={styles.groupSection}>
        <div className={styles.actionsBetween}>
          <h3 className={styles.groupTitle}>
            已保存的站点 Cookie（{String(browser.sites.length)} 个域名）
          </h3>
          <div className={styles.inlineRow}>
            <Button
              icon={ArrowsClockwiseIcon}
              disabled={browser.busy}
              onClick={() => void browser.refreshSites()}
            >
              刷新
            </Button>
            <Button
              icon={TrashIcon}
              variant="danger"
              disabled={browser.busy || browser.sites.length === 0}
              onClick={() => void browser.clearAll()}
            >
              清空全部
            </Button>
          </div>
        </div>

        <div className={styles.cardPadded}>
          {browser.loading ? (
            <div className={styles.loading}>正在读取 Cookie 列表...</div>
          ) : browser.sites.length === 0 ? (
            <div className={styles.mutedText}>当前内置浏览器暂无已保存的站点 Cookie。</div>
          ) : (
            <div className={styles.list}>
              {browser.sites.map((site) => (
                <div key={site.domain} className={styles.listItem}>
                  <div className={styles.listMain}>
                    <div className={styles.listTitleRow}>
                      <span className={styles.listTitle}>{site.domain}</span>
                      <span className={styles.badge}>{String(site.cookieCount)} 条</span>
                    </div>
                  </div>
                  <div className={styles.inlineRow}>
                    <Button
                      disabled={browser.busy}
                      onClick={() => void browser.openBrowser(`https://${site.domain}`)}
                    >
                      打开
                    </Button>
                    <Button
                      disabled={browser.busy}
                      onClick={() => void browser.clearDomain(site.domain)}
                    >
                      清除
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {browser.error && (
        <div className={styles.notice} data-tone="danger" role="alert">
          {browser.error}
        </div>
      )}
      {browser.notice && (
        <div className={styles.notice} data-tone="success" role="status">
          {browser.notice}
        </div>
      )}
    </div>
  );
}
