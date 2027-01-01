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
import { recoverFromCapturedChallenge } from '../clip/challenge-recovery.js';
import { VerificationRequired } from '../clip/verification-required.js';
import { isSafeExternalUrl } from '../clip/capturer-security.js';
import { applyClipUserAgent } from '../clip/clip-ua.js';
import { getBrowserTabService } from '../browser/browser-window-host.js';
import { installCaptureNavigationGuard } from '../clip/navigation-guard.js';
import {
  CLIP_PARTITION,
  ensureClipSession,
  registerClipBeforeRequestObserver,
  registerClipResponseHeaderObserver,
  resolveClipClientUserAgent,
} from '../clip/clip-session.js';
import { getClipSessionCookieHeader } from '../clip/clip-cookies.js';
import {
  inspectPageDom,
  tryExtractBilibiliPageSubtitles,
  watchVideoAccess,
  type PageInspectPayload,
} from './browser-video-dom.js';
import {
  extractCleanMediaFromHtml,
  isCleanMediaCandidateUrl,
  pickBestCleanMedia,
  type CleanMediaCandidate,
} from './clean-media-sniffer.js';
import {
  extractDouyinStreamsFromJson,
  isGenericDouyinTitle,
  type DouyinPageStreams,
} from './douyin-page-streams.js';
import type { VideoProgressCallback } from './video-transcript-resolver.js';

export interface BrowserCapturedVideo {
  readonly finalUrl: string;
  readonly title: string;
  readonly durationSec?: number;
  readonly thumbnailUrl?: string;
  readonly directVideoUrl?: string;
  readonly directVideoConfirmedMuxed?: boolean;
  readonly fallbackVideoUrls?: readonly string[];
  readonly directAudioUrl?: string;
  readonly manifestUrl?: string;
  readonly dashPair?: { readonly videoUrl: string; readonly audioUrl: string };
  readonly headers: Readonly<Record<string, string>>;
  readonly subtitles?: {
    readonly language: string | null;
    readonly segments: readonly VideoTranscriptSegment[];
  };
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

function parseDouyinPageStreams(dom: PageInspectPayload, finalUrl: string): DouyinPageStreams {
  const idMatch = /\/(?:video|note)\/(\d+)/.exec(finalUrl);
  const videoId = idMatch?.[1];
  for (const raw of [dom.renderData, dom.routerData]) {
    if (!raw) continue;
    const extracted = extractDouyinStreamsFromJson(raw, videoId);
    if (extracted.muxedVideoUrls.length > 0 || extracted.dashPair || extracted.title) {
      return extracted;
    }
  }
  return { muxedVideoUrls: [] };
}

function recordSniffedCandidate(
  map: Map<string, CleanMediaCandidate>,
  reqUrl: string,
  contentType?: string,
): void {
  const candidate = isCleanMediaCandidateUrl(reqUrl, contentType);
  if (!candidate) return;
  const prev = map.get(candidate.url);
  if (!prev) {
    map.set(candidate.url, candidate);
    return;
  }
  if (candidate.kind === 'audio' && prev.kind !== 'audio') {
    map.set(candidate.url, candidate);
  } else if (candidate.kind === 'video_only' && prev.kind === 'mp4') {
    map.set(candidate.url, candidate);
  }
}

export async function captureVideoViaBrowser(
  params: {
    readonly url: string;
    readonly reportGates: boolean;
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

  const { session: clipSes } = ensureClipSession(deps.logger);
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
      disableDialogs: params.reportGates,
    },
  });
  // 按 SiteSpec 档位设置捕获窗 UA（确保与内置浏览器标签页保持同源）
  installCaptureNavigationGuard(win.webContents, deps.logger);

  const sniffedByUrl = new Map<string, CleanMediaCandidate>();
  const unsubSniff = registerClipBeforeRequestObserver(clipSes, win.webContents.id, (reqUrl) => {
    recordSniffedCandidate(sniffedByUrl, reqUrl);
  });
  const unsubHeaders = registerClipResponseHeaderObserver(
    clipSes,
    win.webContents.id,
    (reqUrl, contentType) => {
      recordSniffedCandidate(sniffedByUrl, reqUrl, contentType);
    },
  );
  const onAbort = (): void => {
    if (!win.isDestroyed()) win.destroy();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const activeSpecs =
    params.siteSpecs && params.siteSpecs.length > 0 ? params.siteSpecs : getDefaultSiteSpecs();

  try {
    onProgress?.('probing', '正在使用内置浏览器打开页面并检测媒体流...');
    applyClipUserAgent(win.webContents, url, activeSpecs);
    const checkAccess = params.reportGates ? watchVideoAccess(win, url, activeSpecs) : undefined;
    await win.loadURL(url).catch((error: unknown) => {
      deps.logger.warn('video browser loadURL warning', { url, error });
    });
    assertNotAborted(signal);
    checkAccess?.();
    await waitForInitialDocument(win, 12_000);
    let riskCookieCleaned = false;
    let challengeHumanWaits = 0;
    const runChallengeRecovery = async (): Promise<void> => {
      const action = await recoverFromCapturedChallenge({
        win,
        host: new URL(url).hostname.toLowerCase(),
        targetUrl: url,
        signature: 'challenge',
        riskCookieCleaned,
        humanWaitsUsed: challengeHumanWaits,
        siteSpecs: activeSpecs,
        openTab: (target) => getBrowserTabService(deps.logger).openOrFocusTab(target),
        options: {
          signal,
          onProgress: (ev) => {
            onProgress?.('probing', ev.message);
          },
        },
        logger: deps.logger,
        emitStep: () => undefined,
      });
      if (action === 'cookie_cleaned') {
        riskCookieCleaned = true;
      } else {
        challengeHumanWaits += 1;
      }
    };
    await settleAndBypassGates(
      win,
      url,
      {
        signal,
        onProgress: (ev) => {
          onProgress?.('probing', ev.message);
        },
        reportGates: params.reportGates,
        onChallenge: params.reportGates ? undefined : runChallengeRecovery,
      },
      deps.logger,
      activeSpecs,
    );
    assertNotAborted(signal);

    const dom = await inspectPageDom(win);
    checkAccess?.(dom);
    const finalUrl = win.isDestroyed() ? url : win.webContents.getURL() || url;
    const isBili = /bilibili\.com/i.test(finalUrl);
    const isDouyin = /(?:douyin|iesdouyin)\.com/i.test(finalUrl);
    const subtitles = isBili ? await tryExtractBilibiliPageSubtitles(win) : null;
    const douyinStreams: DouyinPageStreams = isDouyin
      ? parseDouyinPageStreams(dom, finalUrl)
      : { muxedVideoUrls: [] };
    const domCandidates = extractCleanMediaFromHtml(dom.html ?? '');
    for (const perfUrl of dom.perfUrls ?? []) {
      const c = isCleanMediaCandidateUrl(perfUrl);
      if (c) domCandidates.push(c);
    }
    if (dom.videoSrc) {
      const direct = isCleanMediaCandidateUrl(dom.videoSrc);
      if (direct) domCandidates.unshift(direct);
    }

    const hasDomDash = Boolean(dom.dashVideo && dom.dashAudio);
    const hasDouyinStructured = Boolean(douyinStreams.muxedVideoUrls[0] || douyinStreams.dashPair);
    const initialBest = pickBestCleanMedia([...sniffedByUrl.values(), ...domCandidates], {
      preferDashPairing: isDouyin,
    });
    const shouldWaitForAudio =
      !hasDomDash &&
      !hasDouyinStructured &&
      !win.isDestroyed() &&
      (!initialBest.video ||
        ((isDouyin || initialBest.video.kind === 'video_only') && !initialBest.audio));
    if (shouldWaitForAudio) {
      await win.webContents
        .executeJavaScript(
          `document.querySelectorAll('video').forEach((v) => { v.muted = true; v.play().catch(() => {}); }); true`,
        )
        .catch(() => false);
      const started = Date.now();
      let firstVideoAt: number | null = initialBest.video ? started : null;
      while (Date.now() - started < 8_000 && !signal?.aborted && !win.isDestroyed()) {
        const cur = pickBestCleanMedia([...sniffedByUrl.values(), ...domCandidates], {
          preferDashPairing: isDouyin,
        });
        if (cur.video && firstVideoAt === null) firstVideoAt = Date.now();
        if (cur.video && cur.audio) break;
        if (cur.video && !isDouyin && cur.video.kind !== 'video_only') break;
        if (firstVideoAt !== null && Date.now() - firstVideoAt >= 3_500) break;
        await sleep(500);
      }
    }
    assertNotAborted(signal);

    const best = pickBestCleanMedia([...sniffedByUrl.values(), ...domCandidates], {
      preferDashPairing: isDouyin,
    });
    const cookie = await getClipSessionCookieHeader(finalUrl);
    const headers: Record<string, string> = {
      'User-Agent': resolveClipClientUserAgent(finalUrl, activeSpecs),
      Referer: defaultRefererForUrl(finalUrl),
      ...(cookie ? { Cookie: cookie } : {}),
    };
    const rawTitle = dom.title?.trim() || '';
    const cleanedMetaDesc = (dom.metaDesc ?? '')
      .trim()
      .replace(/\s*[-—–]\s*抖音\s*$/, '')
      .slice(0, 80)
      .trim();
    const title =
      isDouyin && isGenericDouyinTitle(rawTitle)
        ? douyinStreams.title ||
          dom.h1Title?.trim() ||
          dom.ogTitle?.trim() ||
          cleanedMetaDesc ||
          finalUrl
        : rawTitle || dom.ogTitle?.trim() || douyinStreams.title || finalUrl;
    const poster = [dom.poster, douyinStreams.poster].find((p) => p && isSafeExternalUrl(p));
    const safeDash = (pair?: { readonly videoUrl: string; readonly audioUrl: string }) =>
      pair && isSafeExternalUrl(pair.videoUrl) && isSafeExternalUrl(pair.audioUrl)
        ? pair
        : undefined;
    const dashPair =
      (hasDomDash && dom.dashVideo && dom.dashAudio
        ? safeDash({ videoUrl: dom.dashVideo, audioUrl: dom.dashAudio })
        : undefined) ??
      safeDash(douyinStreams.dashPair) ??
      safeDash(best.dashPair);
    const primaryMuxed = douyinStreams.muxedVideoUrls.find((u) => isSafeExternalUrl(u));
    const rawDirectVideoUrl =
      primaryMuxed ??
      (best.video?.kind === 'mp4' || (best.video?.kind === 'video_only' && !dashPair)
        ? best.video.url
        : undefined);
    const directVideoUrl =
      rawDirectVideoUrl && isSafeExternalUrl(rawDirectVideoUrl) ? rawDirectVideoUrl : undefined;
    const fallbackVideoUrls = [
      ...new Set([
        ...douyinStreams.muxedVideoUrls.slice(1),
        ...(best.fallbackVideoUrls ?? []),
        ...(primaryMuxed && best.video?.url ? [best.video.url] : []),
      ]),
    ]
      .filter((u) => u !== directVideoUrl && isSafeExternalUrl(u))
      .slice(0, 6);
    const manifestUrl =
      best.video?.kind === 'manifest' && isSafeExternalUrl(best.video.url)
        ? best.video.url
        : undefined;
    const directAudioUrl =
      best.audio && isSafeExternalUrl(best.audio.url) ? best.audio.url : undefined;

    return ok({
      finalUrl,
      title,
      durationSec: dom.durationSec,
      ...(poster ? { thumbnailUrl: poster } : {}),
      ...(dashPair ? { dashPair } : {}),
      ...(directVideoUrl ? { directVideoUrl } : {}),
      ...(primaryMuxed ? { directVideoConfirmedMuxed: true } : {}),
      ...(fallbackVideoUrls.length > 0 ? { fallbackVideoUrls } : {}),
      ...(manifestUrl ? { manifestUrl } : {}),
      ...(directAudioUrl ? { directAudioUrl } : {}),
      headers,
      ...(subtitles ? { subtitles } : {}),
    });
  } catch (error: unknown) {
    if (signal?.aborted) {
      return err(createAppError('FORBIDDEN', '浏览器捕获已取消', { retryable: true }));
    }
    if (error instanceof VerificationRequired) throw error;
    return err(
      createAppError(
        'INTERNAL_ERROR',
        error instanceof Error ? error.message : '内置浏览器捕获失败',
        { retryable: true, cause: error },
      ),
    );
  } finally {
    unsubSniff();
    unsubHeaders();
    signal?.removeEventListener('abort', onAbort);
    if (!win.isDestroyed()) win.destroy();
  }
}
