import {
  DESKTOP_CAPTURE_OPTIONS,
  buildSnapshotScript,
  createNetworkActivityTracker,
  detectChallengeSignature,
  isCapturedSnapshotEmptyShell,
  isCaptureLoginLandingPath,
  runBudgetedTrafficScroll,
  settlePostScrollTop,
  settleViewportZero,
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
import { getDefaultSiteSpecs, matchSiteSpecForCapture } from '@clipopo/site-specs';
import { captureScaledJpeg, rescueFailureScene } from '../diagnostics/capture-scene-rescue.js';
import type { FailureSceneSnapshot } from '../diagnostics/trace-types.js';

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
import { VerificationRequired } from './verification-required.js';
import { applyClipUserAgent } from './clip-ua.js';
import { loadWithProxyFallback } from './proxy-load.js';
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
        const configuredSpecs = capturerOptions?.getSiteSpecs?.();
        const activeSpecs =
          configuredSpecs && configuredSpecs.length > 0 ? configuredSpecs : getDefaultSiteSpecs();
        let mainStatus = 0;
        win.webContents.on('did-navigate', (_event, _url, status) => {
          mainStatus = status;
        });
        function checkAccess() {
          assertNotAborted(options?.signal);
          const url = win.webContents.getURL() || pageUrl;
          const title = win.webContents.getTitle();
          const spec = matchSiteSpecForCapture(pageUrl, activeSpecs);
          if (mainStatus === 402) throw new VerificationRequired('paywall', title);
          if (
            mainStatus === 401 ||
            isCaptureLoginLandingPath(new URL(url).pathname, spec.gates?.hardLoginPathPrefixes)
          )
            throw new VerificationRequired('login_required', title);
          if (mainStatus === 403 || mainStatus === 429) {
            logger.info('page verification required', { stage: 'navigation', mainStatus });
            throw new VerificationRequired('challenge', title);
          }
          if (!isSafeExternalUrl(url) || mainStatus >= 400)
            throwAppError('INTERNAL_ERROR', '无法打开网页，响应状态 ' + String(mainStatus));
        }
        const spaDriver = createElectronSpaDriver({
          win,
          siteSpecs: activeSpecs,
          networkTracker,
          options,
          logger,
        });
        spaDriver.onHumanGate = ({ gateKind }) => {
          logger.info('page verification required', { stage: 'viewport', gateKind, mainStatus });
          throw new VerificationRequired(
            gateKind === 'challenge' ? 'challenge' : 'login_required',
            win.webContents.getTitle(),
          );
        };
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

        checkAccess();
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

        checkAccess();
        const challengeSignature = detectChallengeSignature(
          result.html,
          result.metaHints?.title ?? '',
        );
        if (challengeSignature) {
          logger.info('page verification required', { stage: 'snapshot', mainStatus });
          throw new VerificationRequired(
            'challenge',
            result.metaHints?.title || win.webContents.getTitle(),
          );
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
          specId: spec.id,
          proxyMode,
          mediaHintsCount: result.mediaHints?.length ?? 0,
        });
        return result;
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
