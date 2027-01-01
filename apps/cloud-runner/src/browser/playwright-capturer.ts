import {
  DESKTOP_CAPTURE_OPTIONS,
  buildSnapshotScript,
  buildStateExtractorScript,
  detectChallengeSignature,
  formatChromeCaptureUserAgent,
  formatNativeCaptureUserAgent,
  getDefaultCaptureSiteSpecs,
  isCaptureLoginLandingPath,
  isCapturedSnapshotEmptyShell,
  matchCaptureSiteSpec,
  mergeCapturedHints,
  runBudgetedTrafficScroll,
  settlePostScrollTop,
  settleViewportZero,
  type ExtractedPageState,
} from '@clipopo/capture-engine';
import { readVideoTimeline, type BrowserTimeline } from './video-timeline.js';
import { VideoMaterialUnavailable } from '../media/video-material-unavailable.js';
import type { LoggerPort } from '@clipopo/core';
import {
  isXiaohongshuPostUrl,
  isXiaohongshuVideoPost,
  throwAppError,
  type CleanRequest,
  type ClipJobEgress,
  type ClipJobGateReason,
  type SiteSpec,
  type SubmitHtmlSnapshotResponse,
} from '@clipopo/shared';
import type { BrowserContext, Page } from 'playwright-core';
import {
  resolveEgressProxy,
  type EgressProxyConfig,
  type ResolvedPlaywrightProxy,
} from '../egress/proxy-resolver.js';
import type { RunnerNetworkGuard } from '../security/network-guard.js';
import type { ChromiumPool } from './chromium-pool.js';
import {
  attachPlaywrightNetworkTracking,
  CloudGateDetectedError,
  createPlaywrightSpaDriver,
  readSafePageTitle,
} from './playwright-spa-driver.js';

const MAX_SNAPSHOT_HTML_BYTES = 10 * 1024 * 1024;

export interface CapturedCookieEntry {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly path: string;
}

export type CloudCaptureOutcome =
  | {
      readonly kind: 'captured';
      readonly video?: BrowserTimeline;
      readonly cleanRequest: CleanRequest;
      readonly snapshot?: SubmitHtmlSnapshotResponse;
      readonly finalUrl: string;
      readonly cookies: readonly CapturedCookieEntry[];
      readonly proxy: ResolvedPlaywrightProxy | undefined;
      readonly userAgent: string;
    }
  | {
      readonly kind: 'gated';
      readonly gateReason: ClipJobGateReason;
      readonly title: string | undefined;
      readonly finalUrl: string;
      readonly message: string;
    };

interface CaptureParams {
  readonly url: string;
  readonly video?: { longConfirmed: boolean };
  readonly submitPost?: (request: CleanRequest) => Promise<SubmitHtmlSnapshotResponse>;
  readonly egress: ClipJobEgress;
  readonly siteSpecs?: readonly SiteSpec[];
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface CloudArticleCapturer {
  capture(params: CaptureParams): Promise<CloudCaptureOutcome>;
}

function resolveUserAgentForUrl(url: string, siteSpecs: readonly SiteSpec[]): string {
  const spec = matchCaptureSiteSpec(url, siteSpecs);
  const mode = spec.capture?.uaMode ?? 'chrome';
  return mode === 'native' ? formatNativeCaptureUserAgent('') : formatChromeCaptureUserAgent('');
}

async function runPageExtraction(
  params: CaptureParams & {
    readonly page: Page;
    readonly context: BrowserContext;
    readonly activeSpecs: readonly SiteSpec[];
    readonly proxy: ResolvedPlaywrightProxy | undefined;
    readonly userAgent: string;
    readonly networkGuard: RunnerNetworkGuard;
    readonly logger: LoggerPort;
  },
): Promise<CloudCaptureOutcome> {
  const { page, context, url, activeSpecs, proxy, userAgent, timeoutMs, networkGuard, logger } =
    params;
  const snapshotScript = buildSnapshotScript(DESKTOP_CAPTURE_OPTIONS);
  const { tracker, pickBestVideoUrl } = attachPlaywrightNetworkTracking({
    page,
    context,
    networkGuard,
    logger,
  });

  const onAbort = (): void => {
    void page.close().catch(() => undefined);
  };
  params.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const mainResp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    const mainStatus = mainResp?.status() ?? 200;
    const loadedUrl = page.url() || url;
    await networkGuard.assertSafeTargetUrl(loadedUrl);

    if (mainStatus === 402) {
      return {
        kind: 'gated',
        gateReason: 'paywall',
        title: await readSafePageTitle(page),
        finalUrl: loadedUrl,
        message: 'HTTP 402 Payment Required',
      };
    }

    const initialSpec = matchCaptureSiteSpec(loadedUrl, activeSpecs);
    const loadedPathname = new URL(loadedUrl).pathname;
    const isTransient = (initialSpec.capture?.transientPathPrefixes ?? []).some((prefix) =>
      loadedPathname.toLowerCase().startsWith(prefix.toLowerCase()),
    );
    if (
      !isTransient &&
      isCaptureLoginLandingPath(loadedPathname, initialSpec.gates?.hardLoginPathPrefixes)
    ) {
      return {
        kind: 'gated',
        gateReason: 'login_required',
        title: await readSafePageTitle(page),
        finalUrl: loadedUrl,
        message: `Redirected to login page (${loadedPathname})`,
      };
    }

    const spaDriver = createPlaywrightSpaDriver({
      page,
      networkTracker: tracker,
      fallbackUrl: loadedUrl,
    });
    const stage1 = await settleViewportZero({
      driver: spaDriver,
      pageUrl: url,
      siteSpecs: activeSpecs,
      signal: params.signal,
    });
    if (!stage1.ok) {
      if (mainStatus === 401 || mainStatus === 403) {
        return {
          kind: 'gated',
          gateReason: mainStatus === 401 ? 'login_required' : 'challenge',
          title: await readSafePageTitle(page),
          finalUrl: page.url() || loadedUrl,
          message: `HTTP ${String(mainStatus)} blocked on cloud runner`,
        };
      }
      if (!params.video)
        throwAppError('INTERNAL_ERROR', 'Cloud capture timed out without visible article content', {
          retryable: true,
        });
      if ((await page.locator('video,audio').count()) === 0) throw new VideoMaterialUnavailable();
    }

    const spec = stage1.spec;
    let stateSnap: ExtractedPageState | null = null;
    if (spec.capture?.stateExtractorId) {
      const rawState = await page
        .evaluate<unknown>(buildStateExtractorScript(spec, DESKTOP_CAPTURE_OPTIONS.maxMediaHints))
        .catch(() => null);
      if (rawState && typeof rawState === 'object') {
        stateSnap = rawState as ExtractedPageState;
      }
    }

    const scrollPreset = spec.capture?.scrollPreset ?? 'default';
    await runBudgetedTrafficScroll({
      driver: spaDriver,
      scrollPreset,
      hardDeadlineMs: stage1.hardDeadlineMs,
      signal: params.signal,
    });
    await settlePostScrollTop({
      driver: spaDriver,
      spec,
      hardDeadlineMs: stage1.hardDeadlineMs,
      signal: params.signal,
    });

    const collected = await page.evaluate<unknown>(snapshotScript);
    if (
      !collected ||
      typeof collected !== 'object' ||
      typeof (collected as { html?: unknown }).html !== 'string'
    ) {
      throwAppError('INTERNAL_ERROR', 'Failed to collect DOM snapshot from target page', {
        retryable: true,
      });
    }

    const finalUrl = page.url() || loadedUrl;
    await networkGuard.assertSafeTargetUrl(finalUrl);
    const finalPathname = new URL(finalUrl).pathname;
    if (isCaptureLoginLandingPath(finalPathname, spec.gates?.hardLoginPathPrefixes)) {
      return {
        kind: 'gated',
        gateReason: 'login_required',
        title: await readSafePageTitle(page),
        finalUrl,
        message: `Redirected to login page (${finalPathname})`,
      };
    }
    const merged = mergeCapturedHints(
      collected as { html: string; metaHints?: unknown; mediaHints?: unknown },
      stateSnap,
      finalUrl,
      'desktop',
    );
    const sniffedVideo = pickBestVideoUrl();
    const hints = merged.mediaHints ? [...merged.mediaHints] : [];
    if (sniffedVideo && !hints.some((h) => h.kind === 'video' || h.kind === 'embed')) {
      hints.push({ kind: 'video', url: sniffedVideo, role: 'content' });
    }

    const challengeSig = detectChallengeSignature(merged.html, merged.metaHints.title ?? '');
    if (challengeSig) {
      return {
        kind: 'gated',
        gateReason: 'challenge',
        title: merged.metaHints.title || (await readSafePageTitle(page)),
        finalUrl,
        message: `Challenge detected after capture (${challengeSig})`,
      };
    }

    if (isCapturedSnapshotEmptyShell(merged.html, hints.length)) {
      if (params.video)
        throw new VideoMaterialUnavailable('公开页面未加载出音视频内容，请在电脑上重新采集。');
      throwAppError('INTERNAL_ERROR', 'Captured HTML snapshot is an empty shell', {
        retryable: true,
      });
    }

    if (Buffer.byteLength(merged.html, 'utf8') > MAX_SNAPSHOT_HTML_BYTES) {
      throwAppError('INVALID_INPUT', 'Captured HTML snapshot exceeds 10MB limit', {
        retryable: false,
      });
    }

    const rawCookies = await context.cookies().catch(() => []);
    const cookies: CapturedCookieEntry[] = rawCookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
    }));

    const cleanRequest: CleanRequest = {
      url: finalUrl,
      html: merged.html,
      capturedAt: new Date().toISOString(),
      captureProfile: 'desktop',
      metaHints: merged.metaHints,
      ...(hints.length > 0 ? { mediaHints: hints } : {}),
    };
    // Keep the original player alive until the server decides whether this post is a video.
    const post = isXiaohongshuVideoPost(url, finalUrl);
    const snapshot = post ? await params.submitPost?.(cleanRequest) : undefined;
    const video =
      !!params.video || (snapshot?.outcome === 'cleaned' && snapshot.job.pool === 'video');
    if (video && isXiaohongshuPostUrl(url) && (!post || page.url() !== finalUrl))
      throw new VideoMaterialUnavailable('小红书原视频页面已变更，请在电脑上重新采集。');
    return {
      kind: 'captured',
      video: video
        ? await readVideoTimeline(
            page,
            !!params.video?.longConfirmed,
            timeoutMs,
            post ? (stateSnap?.mediaHints ?? []) : undefined,
          )
        : undefined,
      finalUrl,
      cookies,
      proxy,
      userAgent,
      cleanRequest,
      snapshot,
    };
  } catch (error: unknown) {
    if (error instanceof CloudGateDetectedError) {
      return {
        kind: 'gated',
        gateReason: error.gateReason,
        title: error.pageTitle,
        finalUrl: error.finalUrl,
        message: error.message,
      };
    }
    throw error;
  } finally {
    params.signal?.removeEventListener('abort', onAbort);
    await page.close().catch(() => undefined);
  }
}

export function createPlaywrightArticleCapturer(deps: {
  readonly pool: ChromiumPool;
  readonly networkGuard: RunnerNetworkGuard;
  readonly proxyConfig: EgressProxyConfig;
  readonly logger: LoggerPort;
}): CloudArticleCapturer {
  return {
    async capture(params): Promise<CloudCaptureOutcome> {
      await deps.networkGuard.assertSafeTargetUrl(params.url);
      const egressInfo = resolveEgressProxy(params.egress, deps.proxyConfig);
      const activeSpecs =
        params.siteSpecs && params.siteSpecs.length > 0
          ? params.siteSpecs
          : getDefaultCaptureSiteSpecs();
      const userAgent = resolveUserAgentForUrl(params.url, activeSpecs);

      return deps.pool.withContext(
        {
          viewport: { width: 1280, height: 900 },
          deviceScaleFactor: 1,
          userAgent,
          acceptDownloads: false,
          serviceWorkers: 'block',
          ignoreHTTPSErrors: false,
          ...(egressInfo.proxy ? { proxy: egressInfo.proxy } : {}),
        },
        async (context) => {
          const page = await context.newPage();
          page.setDefaultTimeout(params.timeoutMs);
          page.setDefaultNavigationTimeout(params.timeoutMs);
          return runPageExtraction({
            page,
            context,
            ...params,
            activeSpecs,
            proxy: egressInfo.proxy,
            userAgent,
            networkGuard: deps.networkGuard,
            logger: deps.logger,
          });
        },
      );
    },
  };
}
