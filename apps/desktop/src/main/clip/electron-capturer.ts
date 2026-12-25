import {
  DESKTOP_CAPTURE_OPTIONS,
  buildDismissModalScript,
  buildLazyScrollScript,
  buildSnapshotScript,
  buildStateExtractorScript,
  detectChallengeSignature,
  scrollOptionsForPreset,
  type ExtractedPageState,
} from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import {
  CaptureMediaHintSchema,
  CaptureMetaHintsSchema,
  sanitizeDiagnosticUrl,
  throwAppError,
  type CaptureMediaHint,
  type CaptureMetaHints,
  type CaptureProfile,
  type ClipTraceStep,
  type SiteSpec,
} from '@clipopo/shared';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import { BrowserWindow } from 'electron';
import { captureScaledJpeg, rescueFailureScene } from '../diagnostics/capture-scene-rescue.js';
import type { FailureSceneSnapshot } from '../diagnostics/trace-types.js';
import { getBrowserTabService } from '../browser/browser-window-host.js';
import { assertNotAborted, settleAndBypassGates, type GateWaitOptions } from './capture-gates.js';
import { isSafeExternalUrl } from './capturer-security.js';
import { recoverFromCapturedChallenge } from './challenge-recovery.js';
import { applyClipUserAgent } from './clip-ua.js';
import { installCaptureNavigationGuard } from './navigation-guard.js';
import { loadWithProxyFallback } from './proxy-load.js';
import {
  isCleanMediaCandidateUrl,
  pickBestCleanMedia,
  type CleanMediaCandidate,
} from '../video/clean-media-sniffer.js';
import {
  CLIP_PARTITION,
  createClipImageFetcher,
  ensureClipSession,
  registerClipBeforeRequestObserver,
  type FetchedImageBytes,
  type ImageFetcher,
  type MediaFetchOptions,
} from './clip-session.js';

export type { FetchedImageBytes, ImageFetcher, MediaFetchOptions };

export interface CapturedPage {
  readonly html: string;
  readonly finalUrl: string;
  readonly captureProfile?: CaptureProfile;
  readonly metaHints?: CaptureMetaHints;
  readonly mediaHints?: readonly CaptureMediaHint[];
  readonly screenshotPng?: Uint8Array;
  readonly screenshotJpeg?: Uint8Array;
}

export interface PageCaptureRunOptions extends GateWaitOptions {
  readonly captureScreenshot?: boolean;
  readonly onStep?: (step: ClipTraceStep) => void;
  readonly onFailureScene?: (scene: FailureSceneSnapshot) => void;
}

export interface PageCapturer {
  capture(url: string, options?: PageCaptureRunOptions): Promise<CapturedPage>;
}

function mergeHints(
  domSnap: { html: string; metaHints?: unknown; mediaHints?: unknown },
  stateSnap: ExtractedPageState | null,
  finalUrl: string,
): CapturedPage {
  const domMetaParsed = CaptureMetaHintsSchema.safeParse(domSnap.metaHints);
  const stateMetaParsed = CaptureMetaHintsSchema.safeParse(stateSnap?.metaHints);
  const domMeta = domMetaParsed.success ? domMetaParsed.data : {};
  const stateMeta = stateMetaParsed.success ? stateMetaParsed.data : {};

  const mergedMeta: CaptureMetaHints = {
    title: stateMeta.title || domMeta.title,
    canonicalUrl: domMeta.canonicalUrl || stateMeta.canonicalUrl,
    language: domMeta.language || stateMeta.language,
    author: stateMeta.author || domMeta.author,
    published: stateMeta.published || domMeta.published,
    description: stateMeta.description || domMeta.description,
  };

  const mediaHints: CaptureMediaHint[] = [];
  const seen = new Set<string>();
  const liveUrls = new Set<string>();

  const pushUnique = (raw: unknown): void => {
    const parsed = CaptureMediaHintSchema.safeParse(raw);
    if (!parsed.success) return;
    const h = parsed.data;
    if (h.kind === 'live_photo') liveUrls.add(h.url);
    if (h.kind === 'image' && liveUrls.has(h.url)) return;
    const key = `${h.kind}:${h.url}`;
    if (seen.has(key) || mediaHints.length >= DESKTOP_CAPTURE_OPTIONS.maxMediaHints) return;
    seen.add(key);
    mediaHints.push(h);
  };

  for (const h of stateSnap?.mediaHints ?? []) pushUnique(h);
  if (Array.isArray(domSnap.mediaHints)) {
    for (const h of domSnap.mediaHints) pushUnique(h);
  }

  return {
    html: domSnap.html,
    finalUrl,
    captureProfile: 'desktop',
    metaHints: mergedMeta,
    mediaHints: mediaHints.length > 0 ? mediaHints : undefined,
  };
}

export function createElectronCapturer(
  logger: LoggerPort,
  capturerOptions?: { readonly getSiteSpecs?: () => readonly SiteSpec[] },
): {
  readonly capturer: PageCapturer;
  readonly imageFetcher: ImageFetcher;
} {
  const snapshotScript = buildSnapshotScript(DESKTOP_CAPTURE_OPTIONS);
  const imageFetcher = createClipImageFetcher(logger);

  const capturer: PageCapturer = {
    async capture(pageUrl: string, options?: PageCaptureRunOptions): Promise<CapturedPage> {
      if (!isSafeExternalUrl(pageUrl)) {
        throwAppError('INVALID_INPUT', 'Blocked unsafe clip URL', { retryable: false });
      }
      assertNotAborted(options?.signal);

      const { session: clipSes } = ensureClipSession(logger);
      const win = new BrowserWindow({
        width: 1280,
        height: 900,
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
      // UA 由 CLIP_PARTITION 会话统一提供（见 ensureClipSession），
      // 不逐窗口覆写，保证同一分区所有请求 UA 一致。
      installCaptureNavigationGuard(win.webContents, logger);

      const sniffedVideos: CleanMediaCandidate[] = [];
      const seenSniffed = new Set<string>();
      const unsubSniff = registerClipBeforeRequestObserver(
        clipSes,
        win.webContents.id,
        (reqUrl) => {
          const candidate = isCleanMediaCandidateUrl(reqUrl);
          if (!candidate || candidate.kind === 'audio' || seenSniffed.has(candidate.url)) return;
          seenSniffed.add(candidate.url);
          sniffedVideos.push(candidate);
        },
      );

      const onAbort = (): void => {
        if (!win.isDestroyed()) win.destroy();
      };
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      const emitStep = (
        stage: string,
        step: string,
        startedAtMs: number,
        status: 'ok' | 'warn' | 'error',
        detail?: string,
      ): void => {
        options?.onStep?.({
          stage,
          step,
          status,
          startedAt: new Date(startedAtMs).toISOString(),
          durationMs: Math.max(0, Date.now() - startedAtMs),
          ...(detail ? { detail } : {}),
        });
      };

      const onRedirect = (
        _event: unknown,
        redirectUrl: string,
        _isInPlace: boolean,
        isMainFrame: boolean,
      ): void => {
        if (!isMainFrame) return;
        const nowMs = Date.now();
        emitStep('loading', 'redirect', nowMs, 'ok', sanitizeDiagnosticUrl(redirectUrl));
      };
      win.webContents.on('did-redirect-navigation', onRedirect);

      try {
        const clipHost = new URL(pageUrl).hostname.toLowerCase();
        let riskCookieCleaned = false;
        let challengeHumanWaits = 0;
        let challengeRetryRequested = false;
        const configuredSpecs = capturerOptions?.getSiteSpecs?.();
        const activeSpecs =
          configuredSpecs && configuredSpecs.length > 0 ? configuredSpecs : getDefaultSiteSpecs();
        const runChallengeRecovery = async (): Promise<void> => {
          const action = await recoverFromCapturedChallenge({
            win,
            host: clipHost,
            targetUrl: pageUrl,
            signature: 'challenge',
            riskCookieCleaned,
            humanWaitsUsed: challengeHumanWaits,
            siteSpecs: activeSpecs,
            openTab: (url) => getBrowserTabService(logger).openOrFocusTab(url),
            options,
            logger,
            emitStep,
          });
          if (action === 'cookie_cleaned') {
            riskCookieCleaned = true;
            challengeRetryRequested = true;
          } else {
            challengeHumanWaits += 1;
          }
        };
        const gateOptions: GateWaitOptions = {
          ...options,
          onChallenge: runChallengeRecovery,
        };
        for (;;) {
          challengeRetryRequested = false;
          assertNotAborted(options?.signal);
          options?.onProgress?.({ stage: 'loading', message: '正在打开页面并等待正文就绪...' });
          applyClipUserAgent(win.webContents, pageUrl, activeSpecs);
          const loadStart = Date.now();
          const proxyMode = await loadWithProxyFallback(
            win,
            clipSes,
            pageUrl,
            logger,
            options?.signal,
          );
          emitStep('loading', 'proxy_load', loadStart, 'ok', `proxy=${proxyMode}`);

          const gateStart = Date.now();
          const spec = await settleAndBypassGates(win, pageUrl, gateOptions, logger, activeSpecs);
          emitStep('loading', 'gate_settle', gateStart, 'ok', `spec=${spec.id}`);
          if (challengeRetryRequested) {
            challengeRetryRequested = false;
            continue;
          }

          assertNotAborted(options?.signal);
          options?.onProgress?.({ stage: 'extracting', message: '正在提取图文与媒体资源...' });

          let stateSnap: ExtractedPageState | null = null;
          if (spec.capture?.stateExtractorId) {
            const stateStart = Date.now();
            const rawState = (await win.webContents
              .executeJavaScript(
                buildStateExtractorScript(spec, DESKTOP_CAPTURE_OPTIONS.maxMediaHints),
              )
              .catch(() => null)) as unknown;
            if (rawState && typeof rawState === 'object') {
              stateSnap = rawState as ExtractedPageState;
            }
            emitStep(
              'extracting',
              'state_extract',
              stateStart,
              stateSnap ? 'ok' : 'warn',
              `extractor=${spec.capture.stateExtractorId}, hints=${String(stateSnap?.mediaHints?.length ?? 0)}`,
            );
          }

          const scrollStart = Date.now();
          const scrollPreset = spec.capture?.scrollPreset ?? 'default';
          const scrollOpts = scrollOptionsForPreset(scrollPreset);
          await win.webContents
            .executeJavaScript(buildLazyScrollScript({ ...DESKTOP_CAPTURE_OPTIONS, ...scrollOpts }))
            .catch(() => false);
          await win.webContents.executeJavaScript(buildDismissModalScript(spec)).catch(() => 0);
          emitStep('extracting', 'lazy_scroll', scrollStart, 'ok', `preset=${scrollPreset}`);

          const snapStart = Date.now();
          const collected = (await win.webContents.executeJavaScript(snapshotScript)) as unknown;
          if (
            !collected ||
            typeof collected !== 'object' ||
            typeof (collected as { html?: unknown }).html !== 'string'
          ) {
            throw new Error('Failed to capture DOM from target page');
          }
          const finalUrl = win.webContents.getURL() || pageUrl;
          let screenshotJpeg: Uint8Array | undefined;
          if (options?.captureScreenshot && !win.isDestroyed()) {
            screenshotJpeg = await captureScaledJpeg(win);
          }
          const merged = mergeHints(
            collected as { html: string; metaHints?: unknown; mediaHints?: unknown },
            stateSnap,
            finalUrl,
          );
          const existingHints = merged.mediaHints ? [...merged.mediaHints] : [];
          const hasVideoOrEmbed = existingHints.some(
            (h) => h.kind === 'video' || h.kind === 'embed',
          );
          const sniffedBest = pickBestCleanMedia(sniffedVideos).video;
          if (!hasVideoOrEmbed && sniffedBest) {
            existingHints.push({ kind: 'video', url: sniffedBest.url, role: 'content' });
          }
          const withSniffed: CapturedPage =
            existingHints.length > 0 ? { ...merged, mediaHints: existingHints } : merged;
          const result: CapturedPage = screenshotJpeg
            ? { ...withSniffed, screenshotJpeg }
            : withSniffed;

          // 快照层硬闸：CF 的新版混淆拦截页可能在门禁通过后的懒滚动提取期间
          // 被 JS 检测二次弹出，必须在快照后复核，绝不把拦截页当正文返回。
          // 恢复动作与门禁级共用同一闭包（清 Cookie → 弹浏览器等人工，计数共享）。
          const challengeSignature = detectChallengeSignature(
            result.html,
            result.metaHints?.title ?? '',
          );
          if (challengeSignature) {
            await runChallengeRecovery();
            continue;
          }
          emitStep(
            'extracting',
            'dom_snapshot',
            snapStart,
            'ok',
            `htmlBytes=${String(Buffer.byteLength(result.html, 'utf8'))}, mediaHints=${String(result.mediaHints?.length ?? 0)}`,
          );
          logger.info('page capture completed', {
            initialUrl: pageUrl,
            finalUrl,
            specId: spec.id,
            proxyMode,
            mediaHintsCount: result.mediaHints?.length ?? 0,
          });
          return result;
        }
      } catch (error: unknown) {
        if (options?.onFailureScene && !options.signal?.aborted && !win.isDestroyed()) {
          options.onFailureScene(await rescueFailureScene(win, pageUrl));
        }
        throw error;
      } finally {
        if (!win.isDestroyed()) {
          win.webContents.removeListener('did-redirect-navigation', onRedirect);
        }
        unsubSniff();
        options?.signal?.removeEventListener('abort', onAbort);
        if (!win.isDestroyed()) win.destroy();
      }
    },
  };

  return { capturer, imageFetcher };
}
