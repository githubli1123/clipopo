import { detectChallengeSignature, isCaptureLoginLandingPath } from '@clipopo/capture-engine';
import type { SiteSpec, VideoTranscriptSegment } from '@clipopo/shared';
import { matchSiteSpecForCapture } from '@clipopo/site-specs';
import type { BrowserWindow } from 'electron';
import { VerificationRequired } from '../clip/verification-required.js';

export function watchVideoAccess(win: BrowserWindow, target: string, specs: readonly SiteSpec[]) {
  let status = 0;
  win.webContents.on('did-navigate', (_event, _url, code) => {
    status = code;
  });
  return (dom?: PageInspectPayload) => {
    const url = win.webContents.getURL() || target;
    const title = dom?.title || win.webContents.getTitle();
    const spec = matchSiteSpecForCapture(url, specs);
    if (status === 402) throw new VerificationRequired('paywall', title);
    if (
      status === 401 ||
      isCaptureLoginLandingPath(new URL(url).pathname, spec.gates?.hardLoginPathPrefixes)
    )
      throw new VerificationRequired('login_required', title);
    if (
      status === 403 ||
      status === 429 ||
      (dom && detectChallengeSignature(dom.html ?? '', title))
    )
      throw new VerificationRequired('challenge', title);
  };
}

export interface PageInspectPayload {
  readonly title?: string;
  readonly ogTitle?: string;
  readonly h1Title?: string;
  readonly metaDesc?: string;
  readonly poster?: string;
  readonly videoSrc?: string;
  readonly durationSec?: number;
  readonly html?: string;
  readonly dashVideo?: string;
  readonly dashAudio?: string;
  readonly renderData?: string;
  readonly routerData?: string;
  readonly perfUrls?: readonly string[];
}

export async function inspectPageDom(win: BrowserWindow): Promise<PageInspectPayload> {
  if (win.isDestroyed()) return {};
  const raw = (await win.webContents
    .executeJavaScript(
      `(() => {
      const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';
      const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '';
      const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
      const h1Title = document.querySelector('h1')?.textContent?.trim() || '';
      const v = document.querySelector('video');
      const vSrc = v ? (v.currentSrc || v.src || (v.querySelector('source') && v.querySelector('source').src) || '') : '';
      const dash = window.__playinfo__?.data?.dash || window.__playinfo__?.dash;
      const videos = Array.isArray(dash?.video) ? dash.video : [];
      const audios = Array.isArray(dash?.audio) ? dash.audio : [];
      const renderEl = document.getElementById('RENDER_DATA');
      let routerData = '';
      try { if (window._ROUTER_DATA) routerData = JSON.stringify(window._ROUTER_DATA).slice(0, 500000); } catch {}
      const perfUrls = typeof performance?.getEntriesByType === 'function'
        ? performance.getEntriesByType('resource').map((e) => e.name).filter((n) => typeof n === 'string').slice(0, 200)
        : [];
      return {
        title: document.title || '',
        ogTitle,
        h1Title,
        metaDesc,
        poster: ogImg,
        videoSrc: vSrc && !vSrc.startsWith('blob:') ? vSrc : '',
        durationSec: Number.isFinite(v?.duration) && v.duration > 0 ? v.duration : undefined,
        html: document.documentElement?.innerHTML?.slice(0, 400000) || '',
        dashVideo: videos.length ? (videos[videos.length - 1]?.baseUrl || videos[videos.length - 1]?.base_url || '') : '',
        dashAudio: audios.length ? (audios[0]?.baseUrl || audios[0]?.base_url || '') : '',
        renderData: renderEl?.textContent?.slice(0, 500000) || '',
        routerData,
        perfUrls,
      };
    })()`,
    )
    .catch(() => null)) as unknown;
  return raw && typeof raw === 'object' ? raw : {};
}

export async function tryExtractBilibiliPageSubtitles(win: BrowserWindow): Promise<{
  readonly language: string | null;
  readonly segments: readonly VideoTranscriptSegment[];
} | null> {
  if (win.isDestroyed()) return null;
  const raw = (await win.webContents
    .executeJavaScript(
      `(async () => {
      try {
        const bvidMatch = location.href.match(/BV([0-9A-Za-z]+)/i);
        if (!bvidMatch) return null;
        const bvid = 'BV' + bvidMatch[1];
        const pMatch = location.href.match(/[?&]p=(\\d+)/);
        const state = window.__INITIAL_STATE__;
        const pages = state?.videoData?.pages || [];
        const pIdx = pMatch ? Math.max(0, Number(pMatch[1]) - 1) : 0;
        const cid = pages[pIdx]?.cid || pages[0]?.cid || state?.videoData?.cid;
        if (!cid) return null;
        const resp = await fetch('https://api.bilibili.com/x/player/wbi/v2?bvid=' + bvid + '&cid=' + cid, { credentials: 'include' });
        const data = await resp.json();
        const subs = data?.data?.subtitle?.subtitles || [];
        if (!subs.length) return null;
        const isZh = (s) => (s.lan || '').toLowerCase().startsWith('zh') || s.lan === 'ai-zh';
        const track = subs.find((s) => isZh(s) && !s.ai_type) || subs.find(isZh) || subs[0];
        if (!track?.subtitle_url) return null;
        const subUrl = track.subtitle_url.startsWith('//') ? 'https:' + track.subtitle_url : track.subtitle_url;
        const body = await (await fetch(subUrl)).json();
        const segments = (body.body || [])
          .map((b) => ({ startSec: Math.max(0, Number(b.from || 0)), endSec: Math.max(0, Number(b.to || 0)), text: String(b.content || '').trim() }))
          .filter((s) => s.text.length > 0);
        return segments.length ? { language: track.lan || 'zh', segments } : null;
      } catch {
        return null;
      }
    })()`,
    )
    .catch(() => null)) as unknown;
  if (!raw || typeof raw !== 'object') return null;
  const payload = raw as { language?: unknown; segments?: unknown };
  if (!Array.isArray(payload.segments) || payload.segments.length === 0) return null;
  return {
    language: typeof payload.language === 'string' ? payload.language : null,
    segments: payload.segments as VideoTranscriptSegment[],
  };
}
