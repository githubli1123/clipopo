import { scrollOptionsForPreset } from '@clipopo/capture-engine';
import type { ScrollPreset, SiteSpec } from '@clipopo/shared';
import { DEFAULT_GATE_TIMINGS } from '@clipopo/site-specs';
import { assertDriverAlive, isDualSignalQuiet, type SpaCaptureDriver } from './spa-readiness.js';

export type TrafficScrollExitReason =
  | 'disabled'
  | 'bottom_quiet'
  | 'height_converged'
  | 'virtual_evict'
  | 'wave_cap'
  | 'step_cap'
  | 'deadline'
  | 'error';

export interface TrafficScrollSummary {
  readonly containerKind: 'window' | 'element';
  readonly steps: number;
  readonly waves: number;
  readonly heightDelta: number;
  readonly exitReason: TrafficScrollExitReason;
}

export interface PostScrollSettleSummary {
  readonly exitReason: 'top_stable' | 'quiescence' | 'deadline';
  readonly domQuietForMs: number;
}

async function waitForWaveQuiescence(
  driver: SpaCaptureDriver,
  deadlineMs: number,
  windowMs: number,
  signal?: AbortSignal,
): Promise<void> {
  while (driver.nowMs() < deadlineMs) {
    await driver.sleep(100);
    assertDriverAlive(driver, signal);
    const net = driver.getNetworkSnapshot();
    const dom = await driver.runDomSensor();
    if (isDualSignalQuiet(net, dom, windowMs)) {
      return;
    }
  }
}

export async function runBudgetedTrafficScroll(params: {
  readonly driver: SpaCaptureDriver;
  readonly scrollPreset: ScrollPreset;
  readonly hardDeadlineMs: number;
  readonly signal?: AbortSignal;
}): Promise<TrafficScrollSummary> {
  const { driver, scrollPreset, hardDeadlineMs, signal } = params;
  const opts = scrollOptionsForPreset(scrollPreset);
  if (opts.lazyScroll === false) {
    return {
      containerKind: 'window',
      steps: 0,
      waves: 0,
      heightDelta: 0,
      exitReason: 'disabled',
    };
  }

  const stepPx = opts.scrollStepPx ?? 800;
  const scrollDelayMs = opts.scrollDelayMs ?? 100;
  const maxScrollSteps = opts.maxScrollSteps ?? 25;
  const maxTotalPx =
    scrollPreset === 'article_long'
      ? maxScrollSteps * stepPx
      : Math.min(maxScrollSteps * stepPx, DEFAULT_GATE_TIMINGS.scrollMaxTotalPx);
  const scrollDeadlineMs = Math.min(
    hardDeadlineMs - 500,
    driver.nowMs() + DEFAULT_GATE_TIMINGS.scrollBudgetMs,
  );

  let containerKind: 'window' | 'element' = 'window';
  let steps = 0;
  let waves = 0;
  let initialHeight: number | null = null;
  let lastHeight = 0;
  let prevBottomHeight: number | null = null;
  let smallDeltaStreak = 0;
  let exitReason: TrafficScrollExitReason = 'step_cap';

  while (steps < maxScrollSteps) {
    assertDriverAlive(driver, signal);
    if (driver.nowMs() >= scrollDeadlineMs) {
      exitReason = 'deadline';
      break;
    }
    const stepRes = await driver.runScrollStep({ init: steps === 0, stepPx, maxTotalPx });
    if (!stepRes) {
      exitReason = 'error';
      break;
    }
    containerKind = stepRes.containerKind;
    if (initialHeight === null) initialHeight = stepRes.scrollHeight;
    lastHeight = stepRes.scrollHeight;
    steps += 1;

    if (prevBottomHeight !== null) {
      const delta = stepRes.scrollHeight - prevBottomHeight;
      prevBottomHeight = null;
      if (delta <= 0) {
        exitReason = 'height_converged';
        break;
      }
      smallDeltaStreak =
        delta < DEFAULT_GATE_TIMINGS.scrollMinHeightDeltaPx ? smallDeltaStreak + 1 : 0;
      if (smallDeltaStreak >= 2) {
        exitReason = 'height_converged';
        break;
      }
    }

    if (stepRes.status === 'virtual_evict') {
      exitReason = 'virtual_evict';
      break;
    }
    if (stepRes.status === 'pixel_cap') {
      exitReason = 'step_cap';
      break;
    }
    if (stepRes.status === 'scrolling') {
      if (scrollDelayMs > 0) await driver.sleep(scrollDelayMs);
      continue;
    }

    const net = driver.getNetworkSnapshot();
    const dom = await driver.runDomSensor();
    const hasActivity =
      net.activeCriticalCount > 0 ||
      net.noNewCriticalRequestForMs < 250 ||
      (dom !== null && dom.domQuietForMs < 200);
    if (!hasActivity) {
      exitReason = 'bottom_quiet';
      break;
    }
    if (waves >= DEFAULT_GATE_TIMINGS.scrollMaxWaves) {
      exitReason = 'wave_cap';
      break;
    }
    const waveDeadline = Math.min(
      scrollDeadlineMs,
      driver.nowMs() + DEFAULT_GATE_TIMINGS.scrollWaveMaxWaitMs,
    );
    await waitForWaveQuiescence(
      driver,
      waveDeadline,
      DEFAULT_GATE_TIMINGS.scrollWaveQuiescenceMs,
      signal,
    );
    waves += 1;
    prevBottomHeight = stepRes.scrollHeight;
  }

  return {
    containerKind,
    steps,
    waves,
    heightDelta: Math.max(0, lastHeight - (initialHeight ?? lastHeight)),
    exitReason,
  };
}

export async function settlePostScrollTop(params: {
  readonly driver: SpaCaptureDriver;
  readonly spec: SiteSpec;
  readonly hardDeadlineMs: number;
  readonly signal?: AbortSignal;
}): Promise<PostScrollSettleSummary> {
  const { driver, spec, hardDeadlineMs, signal } = params;
  await driver.runScrollReset(false);
  await driver.dismissSoftModals(spec);

  const postDeadlineMs = Math.min(
    Math.max(driver.nowMs() + 250, hardDeadlineMs),
    driver.nowMs() + DEFAULT_GATE_TIMINGS.postScrollMaxWaitMs,
  );
  await driver.sleep(150);
  assertDriverAlive(driver, signal);

  let net = driver.getNetworkSnapshot();
  let dom = await driver.runDomSensor();
  if (net.activeCriticalCount === 0 && (dom?.domQuietForMs ?? 150) >= 140) {
    await driver.runScrollReset(true);
    return { exitReason: 'top_stable', domQuietForMs: dom?.domQuietForMs ?? 150 };
  }

  while (driver.nowMs() < postDeadlineMs) {
    await driver.sleep(100);
    assertDriverAlive(driver, signal);
    net = driver.getNetworkSnapshot();
    dom = await driver.runDomSensor();
    if (
      net.activeCriticalCount === 0 &&
      (dom?.domQuietForMs ?? DEFAULT_GATE_TIMINGS.postScrollQuiescenceMs) >=
        DEFAULT_GATE_TIMINGS.postScrollQuiescenceMs
    ) {
      await driver.runScrollReset(true);
      return {
        exitReason: 'quiescence',
        domQuietForMs: dom?.domQuietForMs ?? DEFAULT_GATE_TIMINGS.postScrollQuiescenceMs,
      };
    }
  }

  await driver.runScrollReset(true);
  return { exitReason: 'deadline', domQuietForMs: dom?.domQuietForMs ?? 0 };
}
