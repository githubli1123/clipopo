import type { WebContentsView } from 'electron';

export interface BrowserTabRecord {
  readonly id: string;
  readonly view: WebContentsView;
  mainStatus?: number;
  xiaohongshuRedirect?: { readonly source: string; readonly noteId: string };
  title: string;
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface BrowserTabSnapshot {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
}

export interface BrowserTabsState {
  readonly tabs: readonly BrowserTabSnapshot[];
  readonly activeTabId: string | null;
}

export const MAX_BROWSER_TABS = 12;
