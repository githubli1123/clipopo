import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type { SiteSpec } from '@clipopo/shared';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import { app, BrowserWindow, WebContentsView } from 'electron';
import { resolveAppIconPath } from '../app-icon.js';
import {
  CLIP_PARTITION,
  ensureClipSession,
  registerClipDownloadPolicy,
} from '../clip/clip-session.js';
import { applyClipUserAgent } from '../clip/clip-ua.js';
import { installCaptureNavigationGuard } from '../clip/navigation-guard.js';
import { showAppWindowWhenReady } from '../show-app-window.js';
import { createSecureWebPreferences } from '../security.js';
import { BROWSER_TAB_STATE_PUSH_CHANNEL } from '../../shared/browser-tabs-ipc.js';
import { isAllowedBrowserTabUrl, normalizeBrowserTabUrl } from './browser-url.js';
import {
  MAX_BROWSER_TABS,
  type BrowserTabRecord,
  type BrowserTabSnapshot,
  type BrowserTabsState,
} from './browser-types.js';

const CHROME_HEIGHT = 70;

/**
 * 内置浏览器多标签管理器（参考 ekko-studio BrowserManager 的 WebContentsView
 * 模式，裁剪 Profile 多开/CDP 自动化/批注）。
 * 移植要点：
 * - 视图 = 真实可见的 WebContentsView（非 offscreen），人机校验可正常交互；
 * - 会话 = persist:webclip（与剪藏采集共享登录态与 cf_clearance）；
 * - 全链路零 UA 干预（ekko 式环境自洽）；
 * - 导航与弹窗沿用 installCaptureNavigationGuard 的 SSRF 安全边界；
 * - 下载仅对浏览器标签放行（默认保存对话框），隐藏采集窗维持取消策略。
 */
export class BrowserTabService {
  private readonly tabs = new Map<string, BrowserTabRecord>();
  private tabOrder: string[] = [];
  private activeTabId: string | null = null;
  private hostWindow: BrowserWindow | null = null;
  private readonly trackedContents = new Set<Electron.WebContents>();
  private unregisterDownloadPolicy: (() => void) | null = null;
  private chromeDevUrl: string | null = null;
  private getSiteSpecs: () => readonly SiteSpec[] = getDefaultSiteSpecs;

  constructor(private readonly logger: LoggerPort) {}

  setSiteSpecsProvider(provider: () => readonly SiteSpec[]): void {
    this.getSiteSpecs = provider;
  }

  setChromeDevUrl(devUrl: string | null | undefined): void {
    this.chromeDevUrl = devUrl ? `${devUrl.replace(/\/+$/, '')}/browser-chrome/index.html` : null;
  }

  ensureHostWindow(): BrowserWindow {
    if (this.hostWindow && !this.hostWindow.isDestroyed()) {
      return this.hostWindow;
    }
    ensureClipSession(this.logger);
    const iconPath =
      process.platform !== 'darwin'
        ? resolveAppIconPath({
            isPackaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
            appPath: app.getAppPath(),
          })
        : undefined;
    const win = new BrowserWindow({
      width: 1180,
      height: 800,
      minWidth: 760,
      minHeight: 520,
      show: false,
      title: '内置浏览器 — Clipopo',
      ...(iconPath ? { icon: iconPath } : {}),
      // chrome 页需经 contextBridge 调用受控 IPC，必须挂与应用一致的沙箱 preload
      webPreferences: createSecureWebPreferences(join(__dirname, '../preload/index.cjs')),
    });
    showAppWindowWhenReady(win);
    void this.loadChromePage(win);
    win.on('resize', () => this.applyActiveBounds());
    win.on('close', () => {
      this.closeAllTabs();
    });
    win.on('closed', () => {
      if (this.hostWindow === win) {
        this.hostWindow = null;
      }
    });
    this.hostWindow = win;
    if (!this.unregisterDownloadPolicy) {
      this.unregisterDownloadPolicy = registerClipDownloadPolicy((contents) =>
        this.trackedContents.has(contents) ? 'default' : 'cancel',
      );
    }
    return win;
  }

  openTab(rawUrl: string): BrowserTabSnapshot {
    const url = normalizeBrowserTabUrl(rawUrl);
    this.ensureHostWindow();
    if (this.tabOrder.length >= MAX_BROWSER_TABS) {
      const oldest = this.tabOrder[0];
      if (oldest) {
        this.closeTab(oldest);
      }
    }
    const tab = this.createTabView(url);
    this.tabs.set(tab.id, tab);
    this.tabOrder.push(tab.id);
    this.activateTab(tab.id);
    return this.snapshotOf(tab);
  }

  /**
   * 剪藏/自动流程用的打开方式：同 URL 已有标签则直接激活复用（避免重复等待时
   * 堆积同 URL 标签），否则新开；无论新建还是复用都把容器窗带到前台，
   * 保证"自动弹出"对用户可见（含最小化恢复）。
   */
  openOrFocusTab(rawUrl: string): void {
    const url = normalizeBrowserTabUrl(rawUrl);
    const existing = [...this.tabs.values()].find((tab) => tab.url === url);
    if (existing) {
      const { changed } = applyClipUserAgent(existing.view.webContents, url, this.getSiteSpecs());
      if (changed) {
        existing.view.webContents.reload();
      }
      this.activateTab(existing.id);
    } else {
      this.openTab(url);
    }
    const win = this.hostWindow;
    if (win && !win.isDestroyed() && !win.webContents.isLoadingMainFrame()) {
      if (win.isMinimized()) {
        win.restore();
      }
      win.show();
      win.focus();
    }
  }

  activateTab(tabId: string): void {
    const win = this.ensureHostWindow();
    const tab = this.tabs.get(tabId);
    if (!tab) {
      return;
    }
    this.activeTabId = tabId;
    for (const [id, record] of this.tabs) {
      if (id === tabId) {
        if (win.contentView.children.indexOf(record.view) < 0) {
          win.contentView.addChildView(record.view);
        }
        record.view.setBounds(this.viewportBounds());
      } else if (win.contentView.children.indexOf(record.view) >= 0) {
        // 非激活标签必须显式摘除：避免僵尸子视图遮挡、泄漏与音频残留
        win.contentView.removeChildView(record.view);
      }
    }
    this.emitState();
  }

  closeTab(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      return;
    }
    this.tabOrder = this.tabOrder.filter((id) => id !== tabId);
    this.tabs.delete(tabId);
    this.trackedContents.delete(tab.view.webContents);
    if (this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.contentView.removeChildView(tab.view);
    }
    try {
      tab.view.webContents.close();
    } catch {
      // already destroyed
    }
    if (this.activeTabId === tabId) {
      this.activeTabId = this.tabOrder[this.tabOrder.length - 1] ?? null;
      if (this.activeTabId) {
        this.activateTab(this.activeTabId);
        return;
      }
      if (this.hostWindow && !this.hostWindow.isDestroyed()) {
        this.hostWindow.close();
      }
    }
    this.emitState();
  }

  navigateTab(tabId: string, rawUrl: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      return;
    }
    const url = normalizeBrowserTabUrl(rawUrl);
    tab.loading = true;
    applyClipUserAgent(tab.view.webContents, url, this.getSiteSpecs());
    void tab.view.webContents.loadURL(url).catch((error: unknown) => {
      this.logger.warn('browser tab navigate warning', { url, error });
    });
    this.emitState();
  }

  tabAction(tabId: string | undefined, action: 'back' | 'forward' | 'reload' | 'stop'): void {
    const targetId = tabId ?? this.activeTabId;
    if (!targetId) {
      return;
    }
    const tab = this.tabs.get(targetId);
    if (!tab) {
      return;
    }
    const wc = tab.view.webContents;
    if (action === 'back' && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (action === 'forward' && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    } else if (action === 'reload') {
      wc.reload();
    } else if (action === 'stop') {
      wc.stop();
    }
  }

  getState(): BrowserTabsState {
    const tabs: BrowserTabSnapshot[] = [];
    for (const id of this.tabOrder) {
      const tab = this.tabs.get(id);
      if (tab) {
        tabs.push(this.snapshotOf(tab));
      }
    }
    return { tabs, activeTabId: this.activeTabId };
  }

  closeAllTabs(): void {
    for (const id of [...this.tabOrder]) {
      this.closeTab(id);
    }
    this.activeTabId = null;
  }

  dispose(): void {
    this.closeAllTabs();
    this.unregisterDownloadPolicy?.();
    this.unregisterDownloadPolicy = null;
  }

  private async loadChromePage(win: BrowserWindow): Promise<void> {
    try {
      if (this.chromeDevUrl) {
        await win.loadURL(this.chromeDevUrl);
      } else {
        await win.loadFile(join(__dirname, '../renderer/browser-chrome/index.html'));
      }
    } catch (error: unknown) {
      this.logger.warn('browser chrome page load warning', { error });
    }
  }

  private createTabView(url: string): BrowserTabRecord {
    const view = new WebContentsView({
      webPreferences: {
        partition: CLIP_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });
    const id = randomUUID();
    const tab: BrowserTabRecord = {
      id,
      view,
      title: url,
      url,
      loading: true,
      canGoBack: false,
      canGoForward: false,
    };
    this.trackedContents.add(view.webContents);
    installCaptureNavigationGuard(view.webContents, this.logger, {
      allowSafePopups: true,
      partition: CLIP_PARTITION,
    });
    this.attachTabEvents(tab);
    applyClipUserAgent(view.webContents, url, this.getSiteSpecs());
    void view.webContents.loadURL(url).catch((error: unknown) => {
      this.logger.warn('browser tab initial load warning', { url, error });
    });
    return tab;
  }

  private attachTabEvents(tab: BrowserTabRecord): void {
    const wc = tab.view.webContents;
    const refresh = (): void => {
      tab.url = wc.getURL() || tab.url;
      tab.title = wc.getTitle() || tab.url;
      tab.canGoBack = wc.navigationHistory.canGoBack();
      tab.canGoForward = wc.navigationHistory.canGoForward();
      this.emitState();
    };
    wc.on('did-start-loading', () => {
      tab.loading = true;
      this.emitState();
    });
    wc.on('did-stop-loading', () => {
      tab.loading = false;
      refresh();
    });
    wc.on('page-title-updated', (_event, title) => {
      tab.title = title || tab.url;
      this.emitState();
    });
    wc.on('did-navigate', refresh);
    wc.on('did-navigate-in-page', refresh);
    wc.on('render-process-gone', () => {
      this.logger.warn('browser tab renderer gone', { url: tab.url });
      tab.loading = false;
      this.emitState();
    });
    wc.setWindowOpenHandler(({ url: popupUrl }) => {
      if (!isAllowedBrowserTabUrl(popupUrl)) {
        this.logger.debug('browser tab popup denied by allowlist', { url: popupUrl });
        return { action: 'deny' };
      }
      // 有意覆盖 navigation-guard 的"popup→子窗口"语义：内置浏览器内弹窗一律转新标签
      this.openTab(popupUrl);
      return { action: 'deny' };
    });
  }

  private applyActiveBounds(): void {
    const win = this.hostWindow;
    if (!win || win.isDestroyed() || !this.activeTabId) {
      return;
    }
    const tab = this.tabs.get(this.activeTabId);
    if (!tab) {
      return;
    }
    if (win.contentView.children.indexOf(tab.view) < 0) {
      win.contentView.addChildView(tab.view);
    }
    tab.view.setBounds(this.viewportBounds());
    tab.view.setVisible(true);
  }

  private viewportBounds(): Electron.Rectangle {
    const win = this.hostWindow;
    if (!win || win.isDestroyed()) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    const { width, height } = win.getContentBounds();
    return { x: 0, y: CHROME_HEIGHT, width, height: Math.max(0, height - CHROME_HEIGHT) };
  }

  private snapshotOf(tab: BrowserTabRecord): BrowserTabSnapshot {
    return {
      id: tab.id,
      title: tab.title,
      url: tab.url,
      loading: tab.loading,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
    };
  }

  private emitState(): void {
    const state = this.getState();
    const win = this.hostWindow;
    if (win && !win.isDestroyed()) {
      win.webContents.send(BROWSER_TAB_STATE_PUSH_CHANNEL, state);
      const activeTitle = this.activeTabId ? (this.tabs.get(this.activeTabId)?.title ?? '') : '';
      win.setTitle(activeTitle ? `${activeTitle} — Clipopo 内置浏览器` : '内置浏览器 — Clipopo');
    }
  }
}
