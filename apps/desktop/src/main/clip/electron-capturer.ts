import {
  DESKTOP_CAPTURE_OPTIONS,
  buildSnapshotScript,
  detectChallengeSignature,
} from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import {
  sanitizeDiagnosticUrl,
  throwAppError,
  type CaptureMediaHint,
  type CaptureMetaHints,
  type CaptureProfile,
  type ClipTraceStep,
  type SiteSpec,
} from '@clipopo/shared';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import { captureScaledJpeg, rescueFailureScene } from '../diagnostics/capture-scene-rescue.js';
import type { FailureSceneSnapshot } from '../diagnostics/trace-types.js';
import { getBrowserTabService } from '../browser/browser-window-host.js';
import {
  assertNotAborted,
  createElectronSpaDriver,
  type GateWaitOptions,
} from './capture-gates.js';
import {
  attachCleanVideoSniffer,
  attachSniffedVideoHint,
  createHiddenClipWindow,
  formatScrollSummaryDetail,
  formatViewportSettleDetail,
  mergeCapturedHints,
  runSiteStateExtractor,
} from './capture-snapshot-helpers.js';
import { isSafeExternalUrl } from './capturer-security.js';
import { recoverFromCapturedChallenge } from './challenge-recovery.js';
import { applyClipUserAgent } from './clip-ua.js';
import { createNetworkActivityTracker } from './network-activity-tracker.js';
import { loadWithProxyFallback } from './proxy-load.js';
import { isCapturedSnapshotEmptyShell, settleViewportZero } from './spa-readiness.js';
import { runBudgetedTrafficScroll, settlePostScrollTop } from './traffic-aware-scroll.js';
import {
  createClipImageFetcher,
  ensureClipSession,
  registerClipNetworkLifecycleObserver,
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
      const win = createHiddenClipWindow(logger);

      const videoSniffer = attachCleanVideoSniffer(clipSes, win.webContents.id);
      const networkTracker = createNetworkActivityTracker();
      const unsubNet = registerClipNetworkLifecycleObserver(
        clipSes,
        win.webContents.id,
        networkTracker,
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
          isChallengeRetryRequested: () => challengeRetryRequested,
        };
        const spaDriver = createElectronSpaDriver({
          win,
          siteSpecs: activeSpecs,
          networkTracker,
          options: gateOptions,
          logger,
        });
        for (;;) {
          challengeRetryRequested = false;
          networkTracker.resetEpoch();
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
          const stage1 = await settleViewportZero({
            driver: spaDriver,
            pageUrl,
            siteSpecs: activeSpecs,
            signal: options?.signal,
          });
          const spec = stage1.spec;
          const gateDetail = formatViewportSettleDetail({
            specId: spec.id,
            exitReason: stage1.exitReason,
            activeInflight: stage1.activeInflight,
            visibleTextLength: stage1.visibleTextLength,
            hasVisibleMedia: stage1.hasVisibleMedia,
          });
          if (!stage1.ok) {
            emitStep('loading', 'gate_settle', gateStart, 'error', gateDetail);
            throwAppError(
              'INTERNAL_ERROR',
              '页面在等待时间内未渲染出可见内容（可能受网络波动或站点访问限制影响），请重试或使用内置浏览器打开检查',
              { retryable: true },
            );
          }
          emitStep(
            'loading',
            'gate_settle',
            gateStart,
            stage1.lowConfidence ? 'warn' : 'ok',
            gateDetail,
          );
          if (challengeRetryRequested || stage1.exitReason === 'human_gate_retry') {
            challengeRetryRequested = false;
            continue;
          }

          assertNotAborted(options?.signal);
          options?.onProgress?.({ stage: 'extracting', message: '正在提取图文与媒体资源...' });

          const stateStart = Date.now();
          const stateSnap = await runSiteStateExtractor(win, spec);
          if (spec.capture?.stateExtractorId) {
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
          const scrollSummary = await runBudgetedTrafficScroll({
            driver: spaDriver,
            scrollPreset,
            hardDeadlineMs: stage1.hardDeadlineMs,
            signal: options?.signal,
          });
          emitStep(
            'extracting',
            'lazy_scroll',
            scrollStart,
            scrollSummary.exitReason === 'error' ? 'warn' : 'ok',
            formatScrollSummaryDetail(scrollPreset, scrollSummary),
          );

          const postStart = Date.now();
          const postSummary = await settlePostScrollTop({
            driver: spaDriver,
            spec,
            hardDeadlineMs: stage1.hardDeadlineMs,
            signal: options?.signal,
          });
          emitStep(
            'extracting',
            'post_scroll_settle',
            postStart,
            postSummary.exitReason === 'deadline' ? 'warn' : 'ok',
            `exit=${postSummary.exitReason}, domQuietMs=${String(postSummary.domQuietForMs)}`,
          );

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
          const merged = mergeCapturedHints(
            collected as { html: string; metaHints?: unknown; mediaHints?: unknown },
            stateSnap,
            finalUrl,
          );
          const result: CapturedPage = attachSniffedVideoHint(
            merged,
            videoSniffer.pickBestVideoUrl(),
            screenshotJpeg,
          );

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
          if (isCapturedSnapshotEmptyShell(result.html, result.mediaHints?.length ?? 0)) {
            emitStep(
              'extracting',
              'dom_snapshot',
              snapStart,
              'error',
              `exit=empty_snapshot, htmlBytes=${String(Buffer.byteLength(result.html, 'utf8'))}`,
            );
            throwAppError(
              'INTERNAL_ERROR',
              '采集到的页面快照为空壳（未包含可见正文或媒体），请重试或使用内置浏览器打开检查',
              { retryable: true },
            );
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
        videoSniffer.dispose();
        unsubNet();
        options?.signal?.removeEventListener('abort', onAbort);
        if (!win.isDestroyed()) win.destroy();
      }
    },
  };

  return { capturer, imageFetcher };
}
