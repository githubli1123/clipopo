import {
  buildDismissModalScript,
  buildDomActivityScript,
  buildLightNudgeScript,
  buildProbeScript,
  buildTrafficScrollResetScript,
  buildTrafficScrollStepScript,
  createNetworkActivityTracker,
  isCleanMediaCandidateUrl,
  pickBestCleanMedia,
  type CleanMediaCandidate,
  type DomActivitySnapshot,
  type NetworkActivityTracker,
  type PageProbeResult,
  type SpaCaptureDriver,
  type TrafficScrollStepConfig,
  type TrafficScrollStepResult,
} from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import type { ClipJobGateReason, SiteSpec } from '@clipopo/shared';
import type { BrowserContext, Page, Request, Response as PwResponse } from 'playwright-core';
import type { RunnerNetworkGuard } from '../security/network-guard.js';

export class CloudGateDetectedError extends Error {
  readonly gateReason: ClipJobGateReason;
  readonly pageTitle: string | undefined;
  readonly finalUrl: string;

  constructor(params: {
    readonly gateReason: ClipJobGateReason;
    readonly pageTitle?: string;
    readonly finalUrl: string;
    readonly message: string;
  }) {
    super(params.message);
    this.name = 'CloudGateDetectedError';
    this.gateReason = params.gateReason;
    this.pageTitle = params.pageTitle;
    this.finalUrl = params.finalUrl;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeEvaluate<T>(page: Page, script: string): Promise<T | null> {
  if (page.isClosed()) {
    return null;
  }
  try {
    const result = await page.evaluate<unknown>(script);
    return result !== undefined && result !== null ? (result as T) : null;
  } catch {
    return null;
  }
}

export async function readSafePageTitle(page: Page): Promise<string | undefined> {
  if (page.isClosed()) return undefined;
  try {
    const title = (await page.title()).trim();
    return title.length > 0 ? title.slice(0, 500) : undefined;
  } catch {
    return undefined;
  }
}

export function attachPlaywrightNetworkTracking(params: {
  readonly page: Page;
  readonly context: BrowserContext;
  readonly networkGuard: RunnerNetworkGuard;
  readonly logger: LoggerPort;
}): {
  readonly tracker: NetworkActivityTracker;
  readonly pickBestVideoUrl: () => string | undefined;
} {
  const { page, context, networkGuard, logger } = params;
  const tracker = createNetworkActivityTracker();
  const sniffedVideos: CleanMediaCandidate[] = [];
  const seenSniffed = new Set<string>();
  const requestIds = new WeakMap<Request, number>();
  let nextReqId = 1;

  const getReqId = (req: Request): number => {
    const existing = requestIds.get(req);
    if (existing !== undefined) return existing;
    const assigned = nextReqId++;
    requestIds.set(req, assigned);
    return assigned;
  };

  void context.route('**/*', async (route) => {
    const req = route.request();
    const reqUrl = req.url();
    const isMainFrame = req.isNavigationRequest() && req.frame() === page.mainFrame();
    const allowed = req.isNavigationRequest()
      ? await networkGuard.isAllowedNavigation(reqUrl, isMainFrame)
      : await networkGuard.isAllowedSubresource(reqUrl);
    if (!allowed) {
      logger.warn('blocked unsafe cloud-runner browser request', {
        url: reqUrl,
        resourceType: req.resourceType(),
      });
      await route.abort('blockedbyclient').catch(() => undefined);
      return;
    }
    const candidate = isCleanMediaCandidateUrl(reqUrl);
    if (candidate && candidate.kind !== 'audio' && !seenSniffed.has(candidate.url)) {
      seenSniffed.add(candidate.url);
      sniffedVideos.push(candidate);
    }
    await route.continue().catch(() => undefined);
  });

  page.on('request', (req: Request) => {
    tracker.onRequestStart?.({
      id: getReqId(req),
      url: req.url(),
      method: req.method(),
      resourceType: req.resourceType(),
      timestampMs: Date.now(),
    });
  });

  page.on('response', (res: PwResponse) => {
    const req = res.request();
    const headers = res.headers();
    const contentType = headers['content-type'] ?? '';
    const rawLen = headers['content-length'];
    const parsedLen = rawLen ? Number.parseInt(rawLen, 10) : Number.NaN;
    tracker.onResponseHeaders?.({
      id: getReqId(req),
      url: res.url(),
      statusCode: res.status(),
      contentType,
      ...(Number.isFinite(parsedLen) && parsedLen >= 0 ? { contentLength: parsedLen } : {}),
      timestampMs: Date.now(),
    });
  });

  const onEnd = (req: Request): void => {
    tracker.onRequestEnd?.({
      id: getReqId(req),
      url: req.url(),
      timestampMs: Date.now(),
    });
  };
  page.on('requestfinished', onEnd);
  page.on('requestfailed', onEnd);

  return {
    tracker,
    pickBestVideoUrl: () => pickBestCleanMedia(sniffedVideos).video?.url,
  };
}

export function createPlaywrightSpaDriver(params: {
  readonly page: Page;
  readonly networkTracker: NetworkActivityTracker;
  readonly fallbackUrl: string;
}): SpaCaptureDriver {
  const { page, networkTracker, fallbackUrl } = params;
  const domActivityScript = buildDomActivityScript();
  const lightNudgeScript = buildLightNudgeScript();

  return {
    async runProbe(spec: SiteSpec, allowTransientWait: boolean): Promise<PageProbeResult | null> {
      const res = await safeEvaluate<PageProbeResult>(
        page,
        buildProbeScript(spec, { allowTransientWait }),
      );
      return res && typeof res === 'object' ? res : null;
    },

    async runDomSensor(): Promise<DomActivitySnapshot | null> {
      const res = await safeEvaluate<DomActivitySnapshot>(page, domActivityScript);
      return res && typeof res === 'object' ? res : null;
    },

    async runLightNudge(): Promise<void> {
      await safeEvaluate<boolean>(page, lightNudgeScript);
    },

    async dismissSoftModals(spec: SiteSpec): Promise<number> {
      const res = await safeEvaluate<number>(page, buildDismissModalScript(spec));
      return typeof res === 'number' ? res : 0;
    },

    async runScrollStep(config: TrafficScrollStepConfig): Promise<TrafficScrollStepResult | null> {
      const res = await safeEvaluate<TrafficScrollStepResult>(
        page,
        buildTrafficScrollStepScript(config),
      );
      return res && typeof res === 'object' ? res : null;
    },

    async runScrollReset(cleanupSensor: boolean): Promise<void> {
      await safeEvaluate<boolean>(page, buildTrafficScrollResetScript(cleanupSensor));
    },

    getCurrentUrl(): string {
      if (page.isClosed()) return fallbackUrl;
      return page.url() || fallbackUrl;
    },

    isDestroyed(): boolean {
      return page.isClosed();
    },

    getNetworkSnapshot() {
      return networkTracker.getSnapshot();
    },

    nowMs: () => Date.now(),

    sleep,

    async onHumanGate({ spec, gateKind, intendedTargetUrl }) {
      const currentUrl = page.isClosed() ? intendedTargetUrl : page.url() || intendedTargetUrl;
      const pageTitle = await readSafePageTitle(page);
      const gateReason: ClipJobGateReason =
        gateKind === 'challenge' ? 'challenge' : 'login_required';
      throw new CloudGateDetectedError({
        gateReason,
        pageTitle,
        finalUrl: currentUrl,
        message: `Page blocked on cloud runner (${spec.id}:${gateKind})`,
      });
    },
  };
}
