import { isXiaohongshuPostUrl } from '@clipopo/shared';
import type { BrowserTabRecord } from './browser-types.js';

function trustedPost(url: URL) {
  return (
    url.protocol === 'https:' &&
    !url.port &&
    !url.username &&
    !url.password &&
    isXiaohongshuPostUrl(url.href)
  );
}

export function isXiaohongshuShare(raw: string) {
  const url = new URL(raw);
  return url.hostname === 'xhslink.com' && trustedPost(url);
}

export function xiaohongshuNoteId(url: URL) {
  if (!trustedPost(url) || url.hostname === 'xhslink.com') return;
  return url.pathname.split('/').filter(Boolean).at(-1);
}

// Only the initial short-link navigation can bind this tab to a post.
export function trackXiaohongshuRedirect(tab: BrowserTabRecord) {
  const wc = tab.view.webContents;
  const source = new URL(tab.url).href;
  let started = false;
  const finish = (destination?: string) => {
    wc.off('did-start-navigation', start);
    wc.off('did-redirect-navigation', redirect);
    const noteId = destination && xiaohongshuNoteId(new URL(destination));
    if (noteId) tab.xiaohongshuRedirect = { source, noteId };
  };
  const start = (event: Electron.WebContentsDidStartNavigationEventParams) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    if (!started && event.url === source) {
      started = true;
      return;
    }
    // Some share pages use location.replace from the short-link document.
    const fromShare = started && event.initiator === wc.mainFrame && event.initiator.url === source;
    finish(fromShare ? event.url : undefined);
  };
  const redirect = (event: Electron.WebContentsDidRedirectNavigationEventParams) => {
    if (event.isMainFrame) finish(started ? event.url : undefined);
  };
  wc.on('did-start-navigation', start);
  wc.on('did-redirect-navigation', redirect);
}
