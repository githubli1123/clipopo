import { EventEmitter } from 'node:events';
import type { LoggerPort } from '@clipopo/core';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import { session } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIP_PARTITION, selectClipWorkspace } from '../clip/clip-session.js';
import { readVerificationPage } from '../clip/verification-page.js';
import { BrowserTabService } from './browser-tab-service.js';
import { MAX_BROWSER_TABS } from './browser-types.js';

class TabContents extends EventEmitter {
  private url = '';
  readonly mainFrame = { url: '', executeJavaScript: vi.fn() };
  readonly isLoadingMainFrame = () => false;
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  readonly getURL = () => this.url;
  readonly getTitle = () => '';
  readonly getUserAgent = () => 'Electron/45.0';
  readonly setUserAgent = vi.fn();
  readonly setWindowOpenHandler = vi.fn();
  readonly reload = vi.fn();
  readonly close = vi.fn();
  readonly isDestroyed = () => this.close.mock.calls.length > 0;
  readonly setAudioMuted = vi.fn();
  readonly loadURL = vi.fn((url: string) => {
    this.emit('did-start-navigation', { url, isMainFrame: true });
    this.commit(url);
    return Promise.resolve();
  });
  commit(url: string) {
    this.url = url;
    this.mainFrame.url = url;
    this.emit('did-navigate', {}, url, 200);
    this.emit('did-stop-loading');
  }
}

const views: { partition: string; contents: TabContents }[] = [];

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '.', userAgentFallback: 'Electron/45.0' },
  session: {
    fromPartition: vi.fn(() => ({
      on: vi.fn(),
      webRequest: { onBeforeSendHeaders: vi.fn(), onBeforeRequest: vi.fn() },
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
    })),
  },
  BrowserWindow: class {
    private readonly events = new EventEmitter();
    readonly webContents = { once: vi.fn(), send: vi.fn(), isLoadingMainFrame: () => false };
    readonly contentView = {
      children: [] as unknown[],
      addChildView(view: unknown) {
        this.children.push(view);
      },
      removeChildView(view: unknown) {
        this.children = this.children.filter((child) => child !== view);
      },
    };
    readonly once = this.events.once.bind(this.events);
    readonly on = this.events.on.bind(this.events);
    readonly loadFile = vi.fn().mockResolvedValue(undefined);
    readonly isDestroyed = () => false;
    readonly isMinimized = () => false;
    readonly getContentBounds = () => ({ width: 1180, height: 800 });
    readonly setTitle = vi.fn();
    readonly show = vi.fn();
    readonly focus = vi.fn();
    readonly close = vi.fn(() => {
      this.events.emit('close');
      this.events.emit('closed');
    });
  },
  WebContentsView: class {
    readonly webContents = new TabContents();
    readonly setBounds = vi.fn();
    constructor({ webPreferences }: { webPreferences: { partition: string } }) {
      views.push({ partition: webPreferences.partition, contents: this.webContents });
    }
  },
}));

const logger: LoggerPort = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  child: () => logger,
};

describe('BrowserTabService', () => {
  let service: BrowserTabService;

  beforeEach(() => {
    service = new BrowserTabService(logger);
  });

  afterEach(() => {
    service.dispose();
    selectClipWorkspace(null);
    views.length = 0;
    vi.clearAllMocks();
  });

  it('keeps the default user agent and page state when navigating and refocusing a tab', () => {
    const first = service.openTab('example.org/start');
    service.navigateTab(first.id, 'example.com/article');
    service.openTab('example.org/other');
    service.openOrFocusTab(' https://example.com/article ');

    expect(service.getState().activeTabId).toBe(first.id);
    expect(views).toHaveLength(2);
    const page = views[0]!.contents;
    expect(page.loadURL.mock.calls).toEqual([
      ['https://example.org/start'],
      ['https://example.com/article'],
    ]);
    expect(page.setUserAgent).not.toHaveBeenCalled();
    expect(page.reload).not.toHaveBeenCalled();

    service.tabAction(first.id, 'reload');
    expect(page.reload).toHaveBeenCalledOnce();
  });

  it('shares the active account capture partition across tabs', () => {
    selectClipWorkspace({ serverUrl: 'https://server.example.org', user: { id: 'reader' } });
    service.openOrFocusTab('example.com/one');
    service.openTab('example.org/two');

    expect(CLIP_PARTITION).toMatch(/^persist:/);
    expect(vi.mocked(session).fromPartition.mock.calls).toContainEqual([CLIP_PARTITION]);
    expect(views.map((view) => view.partition)).toEqual([CLIP_PARTITION, CLIP_PARTITION]);
  });

  it('notifies only when the reused verification tab closes, including after redirects', () => {
    const closed = vi.fn();
    const page = service.openTab('example.org/article');
    const other = service.openTab('example.com/other');
    service.openOrFocusTab(page.url, closed);
    service.openOrFocusTab(page.url);
    void views[0]!.contents.loadURL('https://example.org/redirected');
    service.closeTab(other.id);
    expect(closed).not.toHaveBeenCalled();

    const windowClosed = vi.fn();
    service.ensureHostWindow().on('closed', windowClosed);
    service.closeTab(page.id);
    service.closeTab(page.id);
    expect(windowClosed).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('notifies once for a window close with the verification tab in the background', () => {
    const closed = vi.fn();
    service.openOrFocusTab('example.org/article', closed);
    service.openTab('example.com/other');
    const win = service.ensureHostWindow();
    const windowClosed = vi.fn();
    win.on('closed', windowClosed);
    win.close();
    expect(windowClosed).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledOnce();
    expect(service.getState()).toEqual({ tabs: [], activeTabId: null });
    for (const { contents } of views) expect(contents.close).toHaveBeenCalledOnce();
  });

  it('only retains the current takeover when reopening after a redirect', () => {
    const previous = vi.fn();
    const closed = vi.fn();
    service.openOrFocusTab('example.org/article', previous);
    const original = service.getState().activeTabId!;
    service.navigateTab(original, 'example.org/login');
    service.openOrFocusTab('example.org/article', closed);
    service.closeTab(original);
    expect(previous).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    service.ensureHostWindow().close();
    expect(closed).toHaveBeenCalledOnce();
  });

  it.each(['closeAllTabs', 'dispose'] as const)('does not notify during %s', (method) => {
    const closed = vi.fn();
    service.openOrFocusTab('example.org/article', closed);
    service[method]();
    expect(closed).not.toHaveBeenCalled();
    expect(service.getState().tabs).toHaveLength(0);
  });

  it('forgets an evicted verification tab without notifying on a later window close', () => {
    const closed = vi.fn();
    service.openOrFocusTab('example.org/article', closed);
    for (let i = 0; i < MAX_BROWSER_TABS; i++) service.openTab('example.com/' + i);
    expect(views[0]!.contents.close).toHaveBeenCalledOnce();
    service.ensureHostWindow().close();
    expect(closed).not.toHaveBeenCalled();
  });

  it.each(['tab', 'window'])(
    'detaches the verified view on %s close but finishes reading before destruction',
    async (method) => {
      const read = Promise.withResolvers<void>();
      const closing = vi.fn(() => read.promise);
      const record = service.openOrFocusTab('example.org/article', closing);
      const wc = views[0]!.contents;
      expect(record.mainStatus).toBe(200);
      if (method === 'tab') service.closeTab(record.id);
      else service.ensureHostWindow().close();
      expect(service.getState().tabs).toHaveLength(0);
      expect(closing).toHaveBeenCalledOnce();
      expect(wc.setAudioMuted).toHaveBeenCalledWith(true);
      expect(wc.close).not.toHaveBeenCalled();
      read.resolve();
      await read.promise;
      expect(wc.close).toHaveBeenCalledOnce();
      expect(wc.loadURL).toHaveBeenCalledOnce();
    },
  );

  const target = 'https://linux.do/t/topic/3353039';
  function sample(url = target) {
    return {
      probe: { url, contentReady: true, hasBodyContent: true, gate: null, title: '文章' },
      snapshot: {
        html: '<body>已加载的文章</body>',
        mediaHints: [{ kind: 'image', url: 'https://example.org/a.jpg' }],
      },
    };
  }
  it('reads only the original tab, including a Discourse topic permalink, without reloading', async () => {
    const tab = service.openOrFocusTab(target);
    const wc = views[0]!.contents;
    const url = 'https://linux.do/t/article/3353039/2';
    await wc.loadURL(url);
    service.openTab(target);
    wc.mainFrame.executeJavaScript.mockResolvedValue(sample(url));
    const page = await readVerificationPage(tab, target, [], logger);
    expect(page.html).toContain('已加载的文章');
    expect(page.mediaHints).toHaveLength(1);
    expect(wc.loadURL).toHaveBeenCalledTimes(2);
    expect(wc.setUserAgent).not.toHaveBeenCalled();
    expect(wc.reload).not.toHaveBeenCalled();
    expect(views[1]!.contents.mainFrame.executeJavaScript).not.toHaveBeenCalled();
  });

  const share = 'https://xhslink.com/o/6EqXuKxKzON';
  const detail = 'https://www.rednote.com/discovery/item/123abc?type=video';
  const sameNote = 'https://www.xiaohongshu.com/explore/123abc?from=share';
  it.each(['server', 'short-link script'])(
    'binds a verified share to the first post after a main-frame %s redirect',
    async (kind) => {
      const tab = service.openOrFocusTab(share, vi.fn());
      const wc = views[0]!.contents;
      if (kind === 'server') {
        wc.emit('did-redirect-navigation', { url: detail, isMainFrame: true });
      } else {
        wc.emit('did-start-navigation', {
          url: detail,
          isMainFrame: true,
          initiator: wc.mainFrame,
        });
      }
      wc.commit(detail);
      const site = getDefaultSiteSpecs().find((spec) => spec.id === 'xiaohongshu')!;
      const specs = [{ ...site, hostPatterns: ['www.rednote.com'] }];
      const info = vi.fn();
      wc.mainFrame.executeJavaScript.mockResolvedValue(sample(detail));
      expect(await readVerificationPage(tab, share, specs, { ...logger, info })).toMatchObject({
        finalUrl: detail,
      });
      expect(info).toHaveBeenCalledWith(
        'verification page captured',
        expect.objectContaining({ specId: 'xiaohongshu' }),
      );
      expect(wc.loadURL).toHaveBeenCalledOnce();
      await wc.loadURL('https://www.rednote.com/login');
      await expect(readVerificationPage(tab, share, [], logger)).rejects.toThrow('离开原文');
      await wc.loadURL(sameNote);
      wc.mainFrame.executeJavaScript.mockResolvedValue(sample(sameNote));
      expect(await readVerificationPage(tab, share, [], logger)).toMatchObject({
        finalUrl: sameNote,
      });
      await expect(readVerificationPage(tab, share + 'x', [], logger)).rejects.toThrow('离开原文');
    },
  );
  it.each([
    detail.replace('123abc', 'other'),
    detail.replace('https:', 'http:'),
    detail.replace('.com/', '.com.example.org/'),
    detail.replace('.com/', '.com:1234/'),
    detail.replace('www.', 'user@www.'),
    detail.replace('discovery/item', 'other'),
  ])('never rebinds a short link to %s', async (url) => {
    const tab = service.openOrFocusTab(share, vi.fn());
    const wc = views[0]!.contents;
    wc.emit('did-redirect-navigation', { url: detail, isMainFrame: true });
    wc.emit('did-redirect-navigation', { url, isMainFrame: true });
    wc.commit(url);
    await expect(readVerificationPage(tab, share, [], logger)).rejects.toThrow('离开原文');
    expect(wc.mainFrame.executeJavaScript).not.toHaveBeenCalled();
  });
  it.each(['manual', 'subframe', 'other site', 'child script'])(
    'does not bind a share after a %s navigation',
    async (kind) => {
      const tab = service.openOrFocusTab(share, vi.fn());
      const wc = views[0]!.contents;
      if (kind === 'subframe')
        wc.emit('did-redirect-navigation', { url: detail, isMainFrame: false });
      if (kind === 'other site')
        wc.emit('did-redirect-navigation', { url: 'https://example.org', isMainFrame: true });
      if (kind === 'child script')
        wc.emit('did-start-navigation', {
          url: detail,
          isMainFrame: true,
          initiator: { url: share },
        });
      service.navigateTab(tab.id, detail);
      await expect(readVerificationPage(tab, share, [], logger)).rejects.toThrow('离开原文');
      expect(wc.mainFrame.executeJavaScript).not.toHaveBeenCalled();
    },
  );
  it.each([
    share.replace('https:', 'http:'),
    share.replace('.com/', '.com.example.org/'),
    share.replace('.com/', '.com:8443/'),
    share.replace('xhslink', 'user@xhslink'),
    share.replace('/o/', '/other/'),
    'https://www.xiaohongshu.com/explore/other',
  ])('never treats %s as a trusted short link', async (url) => {
    const tab = service.openOrFocusTab(url, vi.fn());
    const wc = views[0]!.contents;
    wc.emit('did-redirect-navigation', { url: detail, isMainFrame: true });
    wc.commit(detail);
    await expect(readVerificationPage(tab, url, [], logger)).rejects.toThrow('离开原文');
    expect(wc.mainFrame.executeJavaScript).not.toHaveBeenCalled();
  });
  it('uses a new navigation for every takeover and still refuses a login wall', async () => {
    service.openTab(share);
    const tab = service.openOrFocusTab(share, vi.fn());
    const wc = views[1]!.contents;
    wc.emit('did-redirect-navigation', { url: detail, isMainFrame: true });
    wc.commit(detail);
    wc.mainFrame.executeJavaScript.mockResolvedValue({
      ...sample(detail),
      probe: { ...sample(detail).probe, gate: { kind: 'login_wall' } },
    });
    await expect(readVerificationPage(tab, share, [], logger)).rejects.toThrow('还没读到正文');
    expect(views[0]!.contents.mainFrame.executeJavaScript).not.toHaveBeenCalled();
  });
  it.each([
    target + '?other',
    target.replace('3353039', '22'),
    target.replace('linux.do', 'example.org'),
    'https://linux.do/login',
  ])('refuses to read a redirected tab at %s', async (url) => {
    const tab = service.openOrFocusTab(target);
    const wc = views[0]!.contents;
    await wc.loadURL(url);
    await expect(readVerificationPage(tab, target, [], logger)).rejects.toThrow('离开原文');
    expect(wc.mainFrame.executeJavaScript).not.toHaveBeenCalled();
  });
  it('rejects a navigation during the read and an error response', async () => {
    const tab = service.openOrFocusTab(target);
    const wc = views[0]!.contents;
    wc.emit('did-navigate', {}, target, 403);
    await expect(readVerificationPage(tab, target, [], logger)).rejects.toThrow('正文');
    expect(wc.mainFrame.executeJavaScript).not.toHaveBeenCalled();
    await wc.loadURL(target);
    wc.mainFrame.executeJavaScript.mockImplementation(async () => {
      await wc.loadURL('https://example.org/other');
      return sample();
    });
    await expect(readVerificationPage(tab, target, [], logger)).rejects.toThrow('离开原文');
  });
  it.each([
    { probe: { ...sample().probe, gate: { kind: 'challenge' } } },
    { probe: { ...sample().probe, gate: { kind: 'login_wall' } } },
    { snapshot: { html: '<body><form id="challenge-form"></form></body>' } },
    { snapshot: { html: '<body></body>' } },
  ])('does not accept an interstitial or empty tab on HTTP 200', async (override) => {
    const tab = service.openOrFocusTab(target);
    views[0]!.contents.mainFrame.executeJavaScript.mockResolvedValue({ ...sample(), ...override });
    await expect(readVerificationPage(tab, target, [], logger)).rejects.toThrow('还没读到正文');
  });
});
