import { throwAppError, type SiteSpec } from '@clipopo/shared';
import { DEFAULT_GATE_TIMINGS, matchSiteSpecForCapture } from '@clipopo/site-specs';
import type { DomActivitySnapshot } from './dom-quiescence.js';
import type { TrafficScrollStepConfig, TrafficScrollStepResult } from './lazy-scroll.js';
import type { NetworkActivitySnapshot } from './network-activity-tracker.js';
import type { PageProbeResult } from './probe.js';

export type ViewportZeroExitReason =
  | 'fast_ssr'
  | 'spec_ready'
  | 'quiescence'
  | 'nudge_recovered'
  | 'human_gate_retry'
  | 'deadline'
  | 'empty_shell';

export interface ViewportZeroResult {
  readonly ok: boolean;
  readonly spec: SiteSpec;
  readonly exitReason: ViewportZeroExitReason;
  readonly lowConfidence: boolean;
  readonly hardDeadlineMs: number;
  readonly activeInflight: number;
  readonly visibleTextLength: number;
  readonly hasVisibleMedia: boolean;
}

export interface SpaCaptureDriver {
  runProbe(spec: SiteSpec, allowTransientWait: boolean): Promise<PageProbeResult | null>;
  runDomSensor(): Promise<DomActivitySnapshot | null>;
  runLightNudge(): Promise<void>;
  dismissSoftModals(spec: SiteSpec): Promise<number>;
  runScrollStep(config: TrafficScrollStepConfig): Promise<TrafficScrollStepResult | null>;
  runScrollReset(cleanupSensor: boolean): Promise<void>;
  getCurrentUrl(): string;
  isDestroyed(): boolean;
  getNetworkSnapshot(): NetworkActivitySnapshot;
  nowMs(): number;
  sleep(ms: number): Promise<void>;
  onHumanGate?(params: {
    readonly spec: SiteSpec;
    readonly gateKind: 'login_wall' | 'challenge';
    readonly intendedTargetUrl: string;
  }): Promise<{ readonly targetUrl: string; readonly retryRequested?: boolean }>;
}

export function assertDriverAlive(driver: SpaCaptureDriver, signal?: AbortSignal): void {
  if (signal?.aborted) {
    throwAppError('FORBIDDEN', '剪藏已取消', { retryable: true });
  }
  if (driver.isDestroyed()) {
    throwAppError('FORBIDDEN', '采集窗口已关闭，剪藏已中止', { retryable: true });
  }
}

export function isDualSignalQuiet(
  net: NetworkActivitySnapshot,
  dom: DomActivitySnapshot | null,
  windowMs: number,
): boolean {
  if (net.activeCriticalCount > 0 || net.networkQuietForMs < windowMs) {
    return false;
  }
  return dom ? dom.domQuietForMs >= windowMs : true;
}

function buildResult(params: {
  readonly ok: boolean;
  readonly spec: SiteSpec;
  readonly exitReason: ViewportZeroExitReason;
  readonly lowConfidence: boolean;
  readonly hardDeadlineMs: number;
  readonly net: NetworkActivitySnapshot;
  readonly dom: DomActivitySnapshot | null;
  readonly probe: PageProbeResult | null;
}): ViewportZeroResult {
  return {
    ok: params.ok,
    spec: params.spec,
    exitReason: params.exitReason,
    lowConfidence: params.lowConfidence,
    hardDeadlineMs: params.hardDeadlineMs,
    activeInflight: params.net.activeCriticalCount,
    visibleTextLength: params.dom?.visibleTextLength ?? params.probe?.visibleTextLength ?? 0,
    hasVisibleMedia: params.dom?.hasVisibleMedia ?? params.probe?.hasVisibleMedia ?? false,
  };
}

async function tryFastTrackConfirm(params: {
  readonly driver: SpaCaptureDriver;
  readonly spec: SiteSpec;
  readonly initialProbe: PageProbeResult | null;
  readonly initialDom: DomActivitySnapshot | null;
  readonly initialNet: NetworkActivitySnapshot;
  readonly resolveSpec: () => SiteSpec;
  readonly hardDeadlineMs: number;
  readonly signal?: AbortSignal;
}): Promise<ViewportZeroResult | null> {
  const {
    driver,
    spec,
    initialProbe,
    initialDom,
    initialNet,
    resolveSpec,
    hardDeadlineMs,
    signal,
  } = params;
  const specReadyFast = spec.id !== 'generic' && Boolean(initialProbe?.contentReady);
  const fastSsr =
    spec.id === 'generic' &&
    initialNet.activeCriticalCount === 0 &&
    Boolean(initialDom?.substantialSsrContent) &&
    Boolean(initialProbe?.contentReady);

  if (!specReadyFast && !fastSsr) return null;

  await driver.sleep(DEFAULT_GATE_TIMINGS.fastSsrConfirmMs);
  assertDriverAlive(driver, signal);
  const nextSpec = resolveSpec();
  const confirmProbe = await driver.runProbe(nextSpec, false);
  const confirmDom = await driver.runDomSensor();
  const confirmNet = driver.getNetworkSnapshot();
  if (confirmProbe?.gate?.kind === 'challenge' || confirmProbe?.gate?.kind === 'login_wall') {
    return null;
  }
  if (confirmProbe?.gate?.kind === 'soft_modal') {
    await driver.dismissSoftModals(nextSpec);
  }
  if (specReadyFast && confirmProbe?.contentReady) {
    return buildResult({
      ok: true,
      spec: nextSpec,
      exitReason: 'spec_ready',
      lowConfidence: false,
      hardDeadlineMs,
      net: confirmNet,
      dom: confirmDom,
      probe: confirmProbe,
    });
  }
  if (
    fastSsr &&
    confirmNet.activeCriticalCount === 0 &&
    confirmNet.noNewCriticalRequestForMs >= 150 &&
    Boolean(confirmDom?.hasMeaningfulContent)
  ) {
    return buildResult({
      ok: true,
      spec: nextSpec,
      exitReason: 'fast_ssr',
      lowConfidence: false,
      hardDeadlineMs,
      net: confirmNet,
      dom: confirmDom,
      probe: confirmProbe,
    });
  }
  return null;
}

export async function settleViewportZero(params: {
  readonly driver: SpaCaptureDriver;
  readonly pageUrl: string;
  readonly siteSpecs: readonly SiteSpec[];
  readonly signal?: AbortSignal;
}): Promise<ViewportZeroResult> {
  const { driver, pageUrl, siteSpecs, signal } = params;
  let stageStartMs = driver.nowMs();
  let hardDeadlineMs = stageStartMs + DEFAULT_GATE_TIMINGS.totalCaptureDeadlineMs;
  let stage1DeadlineMs = Math.min(
    hardDeadlineMs,
    stageStartMs + DEFAULT_GATE_TIMINGS.hydrationDeadlineMs,
  );
  let intendedTargetUrl = pageUrl;
  let nudgeUsed = false;

  const resolveSpec = (): SiteSpec =>
    matchSiteSpecForCapture(driver.getCurrentUrl() || intendedTargetUrl, siteSpecs);

  const handleHardGate = async (
    spec: SiteSpec,
    gateKind: 'login_wall' | 'challenge',
  ): Promise<ViewportZeroResult | null> => {
    if (!driver.onHumanGate) return null;
    const outcome = await driver.onHumanGate({ spec, gateKind, intendedTargetUrl });
    intendedTargetUrl = outcome.targetUrl;
    stageStartMs = driver.nowMs();
    hardDeadlineMs = stageStartMs + DEFAULT_GATE_TIMINGS.totalCaptureDeadlineMs;
    stage1DeadlineMs = Math.min(
      hardDeadlineMs,
      stageStartMs + DEFAULT_GATE_TIMINGS.hydrationDeadlineMs,
    );
    if (!outcome.retryRequested) return null;
    return buildResult({
      ok: true,
      spec: resolveSpec(),
      exitReason: 'human_gate_retry',
      lowConfidence: false,
      hardDeadlineMs,
      net: driver.getNetworkSnapshot(),
      dom: null,
      probe: null,
    });
  };

  assertDriverAlive(driver, signal);
  let spec = resolveSpec();
  const initialProbe = await driver.runProbe(spec, true);
  if (initialProbe?.redirectTargetUrl) intendedTargetUrl = initialProbe.redirectTargetUrl;
  const initialDom = await driver.runDomSensor();
  const initialNet = driver.getNetworkSnapshot();

  if (initialProbe?.gate?.kind === 'challenge' || initialProbe?.gate?.kind === 'login_wall') {
    const early = await handleHardGate(spec, initialProbe.gate.kind);
    if (early) return early;
  } else {
    if (initialProbe?.gate?.kind === 'soft_modal') {
      await driver.dismissSoftModals(spec);
    }
    const fast = await tryFastTrackConfirm({
      driver,
      spec,
      initialProbe,
      initialDom,
      initialNet,
      resolveSpec,
      hardDeadlineMs,
      signal,
    });
    if (fast) return fast;
  }

  while (driver.nowMs() < stage1DeadlineMs) {
    await driver.sleep(DEFAULT_GATE_TIMINGS.quiescencePollMs);
    assertDriverAlive(driver, signal);
    spec = resolveSpec();
    const graceMs = spec.capture?.transientGraceMs ?? DEFAULT_GATE_TIMINGS.defaultTransientGraceMs;
    const probe = await driver.runProbe(spec, driver.nowMs() - stageStartMs < graceMs);
    if (probe?.redirectTargetUrl) intendedTargetUrl = probe.redirectTargetUrl;

    if (probe?.gate?.kind === 'challenge' || probe?.gate?.kind === 'login_wall') {
      const early = await handleHardGate(spec, probe.gate.kind);
      if (early) return early;
      continue;
    }
    if (probe?.gate?.kind === 'soft_modal') await driver.dismissSoftModals(spec);
    if (probe?.gate?.kind === 'transient_wait') continue;

    const dom = await driver.runDomSensor();
    const net = driver.getNetworkSnapshot();
    const hasMeaningful = dom ? dom.hasMeaningfulContent : Boolean(probe?.hasBodyContent);

    if (
      spec.id !== 'generic' &&
      probe?.contentReady &&
      (dom?.domQuietForMs ?? DEFAULT_GATE_TIMINGS.specReadyConfirmMs) >=
        DEFAULT_GATE_TIMINGS.specReadyConfirmMs
    ) {
      return buildResult({
        ok: true,
        spec,
        exitReason: 'spec_ready',
        lowConfidence: false,
        hardDeadlineMs,
        net,
        dom,
        probe,
      });
    }

    if (hasMeaningful && isDualSignalQuiet(net, dom, DEFAULT_GATE_TIMINGS.quiescenceWindowMs)) {
      return buildResult({
        ok: true,
        spec,
        exitReason: nudgeUsed ? 'nudge_recovered' : 'quiescence',
        lowConfidence: false,
        hardDeadlineMs,
        net,
        dom,
        probe,
      });
    }

    if (
      !nudgeUsed &&
      !hasMeaningful &&
      stage1DeadlineMs - driver.nowMs() > DEFAULT_GATE_TIMINGS.nudgeWaitMs &&
      isDualSignalQuiet(net, dom, DEFAULT_GATE_TIMINGS.quiescenceWindowMs)
    ) {
      nudgeUsed = true;
      await driver.runLightNudge();
    }
  }

  spec = resolveSpec();
  const finalProbe = await driver.runProbe(spec, false);
  const finalDom = await driver.runDomSensor();
  const finalNet = driver.getNetworkSnapshot();
  if (
    finalProbe &&
    !finalProbe.contentReady &&
    (finalProbe.gate?.kind === 'login_wall' || finalProbe.gate?.kind === 'challenge')
  ) {
    throwAppError('FORBIDDEN', '页面仍处于登录或安全验证拦截状态，已中止剪藏', {
      retryable: true,
    });
  }
  const finalMeaningful = Boolean(finalDom?.hasMeaningfulContent || finalProbe?.contentReady);
  return buildResult({
    ok: finalMeaningful,
    spec,
    exitReason: finalMeaningful ? 'deadline' : 'empty_shell',
    lowConfidence: true,
    hardDeadlineMs,
    net: finalNet,
    dom: finalDom,
    probe: finalProbe,
  });
}

export function isCapturedSnapshotEmptyShell(html: string, mediaHintsCount: number): boolean {
  if (mediaHintsCount > 0) return false;
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const bodyHtml = bodyMatch?.[1] ?? html;
  if (/<(?:img|video|audio|iframe|pre|code|table|canvas|math)\b/i.test(bodyHtml)) {
    return false;
  }
  const stripped = bodyHtml
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/\s+/g, '')
    .trim();
  return stripped.length === 0;
}
