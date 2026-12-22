import type { LoggerPort } from '@clipopo/core';
import {
  createAppError,
  err,
  ok,
  type AppError,
  type Result,
  type SiteSpec,
  type VideoTranscriptSegment,
} from '@clipopo/shared';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import { BrowserWindow } from 'electron';
import {
  assertNotAborted,
  settleAndBypassGates,
  sleep,
  waitForInitialDocument,
} from '../clip/capture-gates.js';
import { isSafeExternalUrl } from '../clip/capturer-security.js';
import {
  CLIP_PARTITION,
  ensureClipSession,
  getClipSessionCookieHeader,
  registerClipBeforeRequestObserver,
} from '../clip/clip-session.js';
import {
  extractCleanMediaFromHtml,
  isCleanMediaCandidateUrl,
  pickBestCleanMedia,
  type CleanMediaCandidate,
} from './clean-media-sniffer.js';
import type { VideoProgressCallback } from './video-transcript-resolver.js';

export interface BrowserCapturedVideo {
  readonly finalUrl: string;
  readonly title: string;
  readonly thumbnailUrl?: string;
  readonly directVideoUrl?: string;
  readonly directAudioUrl?: string;
  readonly manifestUrl?: string;
  readonly dashPair?: { readonly videoUrl: string; readonly audioUrl: string };
  readonly headers: Readonly<Record<string, string>>;
  readonly subtitles?: {
    readonly language: string | null;
    readonly segments: readonly VideoTranscriptSegment[];
  };
}

interface PageInspectPayload {
  readonly title?: string;
  readonly poster?: string;
  readonly videoSrc?: string;
  readonly html?: string;
  readonly dashVideo?: string;
  readonly dashAudio?: string;
}

function defaultRefererForUrl(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host.includes('bilibili.com')) return 'https://www.bilibili.com/';
    if (host.includes('douyin.com')) return 'https://www.douyin.com/';
    if (host.includes('xiaohongshu.com')) return 'https://www.xiaohongshu.com/';
  } catch {
    // Fallback to rawUrl
  }
  return rawUrl;
}

async function inspectPageDom(win: BrowserWindow): Promise<PageInspectPayload> {
  if (win.isDestroyed()) return {};
  const raw = (await win.webContents
    .executeJavaScript(
      `(() => {
      const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';
      const v = document.querySelector('video');
      const vSrc = v ? (v.currentSrc || v.src || (v.querySelector('source') && v.querySelector('source').src) || '') : '';
      const dash = window.__playinfo__?.data?.dash || window.__playinfo__?.dash;
      const videos = Array.isArray(dash?.video) ? dash.video : [];
      const audios = Array.isArray(dash?.audio) ? dash.audio : [];
      return {
        title: document.title || '',
        poster: ogImg,
        videoSrc: vSrc && !vSrc.startsWith('blob:') ? vSrc : '',
        html: document.documentElement?.innerHTML?.slice(0, 400000) || '',
        dashVideo: videos.length ? (videos[videos.length - 1]?.baseUrl || videos[videos.length - 1]?.base_url || '') : '',
        dashAudio: audios.length ? (audios[0]?.baseUrl || audios[0]?.base_url || '') : '',
      };
    })()`,
    )
    .catch(() => null)) as unknown;
  return raw && typeof raw === 'object' ? raw : {};
}

async function tryExtractBilibiliPageSubtitles(win: BrowserWindow): Promise<{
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

export async function captureVideoViaBrowser(
  params: {
    readonly url: string;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly siteSpecs?: readonly SiteSpec[];
  },
  deps: { readonly logger: LoggerPort },
): Promise<Result<BrowserCapturedVideo, AppError>> {
  const { url, signal, onProgress } = params;
  if (!isSafeExternalUrl(url)) {
    return err(createAppError('INVALID_INPUT', 'Blocked unsafe video URL', { retryable: false }));
  }
  if (signal?.aborted) {
    return err(createAppError('FORBIDDEN', '浏览器捕获已取消', { retryable: true }));
  }

  const { session: clipSes, userAgent } = ensureClipSession(deps.logger);
  const win = new BrowserWindow({
    width: 1120,
    height: 760,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      partition: CLIP_PARTITION,
      backgroundThrottling: false,
    },
  });
  win.webContents.setUserAgent(userAgent);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const sniffed: CleanMediaCandidate[] = [];
  const seen = new Set<string>();
  const unsubSniff = registerClipBeforeRequestObserver(clipSes, win.webContents.id, (reqUrl) => {
    const candidate = isCleanMediaCandidateUrl(reqUrl);
    if (!candidate || seen.has(candidate.url)) return;
    seen.add(candidate.url);
    sniffed.push(candidate);
  });
  const onAbort = (): void => {
    if (!win.isDestroyed()) win.destroy();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    onProgress?.('probing', '正在使用内置浏览器打开页面并检测媒体流...');
    await win.loadURL(url).catch((error: unknown) => {
      deps.logger.warn('video browser loadURL warning', { url, error });
    });
    assertNotAborted(signal);
    await waitForInitialDocument(win, 12_000);
    await settleAndBypassGates(
      win,
      url,
      {
        signal,
        onProgress: (ev) => {
          onProgress?.('probing', ev.message);
        },
      },
      deps.logger,
      params.siteSpecs && params.siteSpecs.length > 0 ? params.siteSpecs : getDefaultSiteSpecs(),
    );
    assertNotAborted(signal);

    const dom = await inspectPageDom(win);
    const finalUrl = win.isDestroyed() ? url : win.webContents.getURL() || url;
    const isBili = /bilibili\.com/i.test(finalUrl);
    const subtitles = isBili ? await tryExtractBilibiliPageSubtitles(win) : null;
    const domCandidates = extractCleanMediaFromHtml(dom.html ?? '');
    if (dom.videoSrc) {
      const direct = isCleanMediaCandidateUrl(dom.videoSrc);
      if (direct) domCandidates.unshift(direct);
    }

    const hasDash = Boolean(dom.dashVideo && dom.dashAudio);
    if (
      !hasDash &&
      !pickBestCleanMedia([...sniffed, ...domCandidates]).video &&
      !win.isDestroyed()
    ) {
      await win.webContents
        .executeJavaScript(
          `document.querySelectorAll('video').forEach((v) => { v.muted = true; v.play().catch(() => {}); }); true`,
        )
        .catch(() => false);
      const started = Date.now();
      while (Date.now() - started < 8_000 && !signal?.aborted && !win.isDestroyed()) {
        if (pickBestCleanMedia(sniffed).video) break;
        await sleep(500);
      }
    }
    assertNotAborted(signal);

    const best = pickBestCleanMedia([...sniffed, ...domCandidates]);
    const cookie = await getClipSessionCookieHeader(finalUrl);
    const headers: Record<string, string> = {
      'User-Agent': userAgent,
      Referer: defaultRefererForUrl(finalUrl),
      ...(cookie ? { Cookie: cookie } : {}),
    };
    const title = dom.title?.trim() || finalUrl;

    return ok({
      finalUrl,
      title,
      ...(dom.poster && isSafeExternalUrl(dom.poster) ? { thumbnailUrl: dom.poster } : {}),
      ...(hasDash && dom.dashVideo && dom.dashAudio
        ? { dashPair: { videoUrl: dom.dashVideo, audioUrl: dom.dashAudio } }
        : {}),
      ...(best.video?.kind === 'mp4' ? { directVideoUrl: best.video.url } : {}),
      ...(best.video?.kind === 'manifest' ? { manifestUrl: best.video.url } : {}),
      ...(best.audio ? { directAudioUrl: best.audio.url } : {}),
      headers,
      ...(subtitles ? { subtitles } : {}),
    });
  } catch (error: unknown) {
    if (signal?.aborted) {
      return err(createAppError('FORBIDDEN', '浏览器捕获已取消', { retryable: true }));
    }
    return err(
      createAppError(
        'INTERNAL_ERROR',
        error instanceof Error ? error.message : '内置浏览器捕获失败',
        { retryable: true, cause: error },
      ),
    );
  } finally {
    unsubSniff();
    signal?.removeEventListener('abort', onAbort);
    if (!win.isDestroyed()) win.destroy();
  }
}
