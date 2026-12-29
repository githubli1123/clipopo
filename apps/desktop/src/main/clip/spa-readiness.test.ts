import vm from 'node:vm';
import { getDefaultSiteSpecs, matchSiteSpecForCapture } from '@clipopo/site-specs';
import { DOMParser } from 'linkedom';
import {
  buildDomActivityScript,
  buildLightNudgeScript,
  buildProbeScript,
  buildTrafficScrollResetScript,
  buildTrafficScrollStepScript,
  type DomActivitySnapshot,
  type PageProbeResult,
  type TrafficScrollStepConfig,
  type TrafficScrollStepResult,
} from '@clipopo/capture-engine';
import { describe, expect, it, vi } from 'vitest';
import { createNetworkActivityTracker } from './network-activity-tracker.js';
import {
  isCapturedSnapshotEmptyShell,
  settleViewportZero,
  type SpaCaptureDriver,
} from './spa-readiness.js';
import { runBudgetedTrafficScroll, settlePostScrollTop } from './traffic-aware-scroll.js';

interface SimState {
  nowMs: number;
  url: string;
  visibleTextLength: number;
  hasVisibleMedia: boolean;
  isSkeletonOnly: boolean;
  substantialSsrContent: boolean;
  explicitReady: boolean;
  lastMutationMs: number;
  mutationCount: number;
  scrollHeight: number;
  scrollY: number;
  containerKind: 'window' | 'element';
  virtualEvictAtStep?: number;
}

function createSimHarness(
  initial: Partial<SimState>,
  onTick?: (
    nowMs: number,
    state: SimState,
    tracker: ReturnType<typeof createNetworkActivityTracker>,
  ) => void,
) {
  const state: SimState = {
    nowMs: 0,
    url: 'https://example.com/post/1',
    visibleTextLength: 0,
    hasVisibleMedia: false,
    isSkeletonOnly: false,
    substantialSsrContent: false,
    explicitReady: false,
    lastMutationMs: 0,
    mutationCount: 0,
    scrollHeight: 1_800,
    scrollY: 0,
    containerKind: 'window',
    ...initial,
  };
  const tracker = createNetworkActivityTracker({ nowMs: () => state.nowMs });
  const nudgeSpy = vi.fn(() => Promise.resolve());
  const resetSpy = vi.fn(() => {
    state.scrollY = 0;
    return Promise.resolve();
  });
  let scrollSteps = 0;

  const advanceTo = (targetMs: number): void => {
    while (state.nowMs < targetMs) {
      state.nowMs = Math.min(targetMs, state.nowMs + 50);
      onTick?.(state.nowMs, state, tracker);
    }
  };

  const driver: SpaCaptureDriver = {
    runProbe(spec) {
      const hasBodyContent =
        (state.visibleTextLength > 0 || state.hasVisibleMedia) && !state.isSkeletonOnly;
      const contentReady = spec.id === 'generic' ? hasBodyContent : state.explicitReady;
      const res: PageProbeResult = {
        url: state.url,
        pathname: new URL(state.url).pathname,
        title: 'Test',
        readyState: 'complete',
        contentReady,
        hasBodyContent,
        visibleTextLength: state.visibleTextLength,
        hasVisibleMedia: state.hasVisibleMedia,
        isSkeletonOnly: state.isSkeletonOnly,
        redirectTargetUrl: null,
        gate: null,
      };
      return Promise.resolve(res);
    },
    runDomSensor() {
      const hasMeaningfulContent =
        (state.visibleTextLength > 0 || state.hasVisibleMedia) && !state.isSkeletonOnly;
      const snap: DomActivitySnapshot = {
        nowMs: state.nowMs,
        readyState: 'complete',
        domQuietForMs: Math.max(0, state.nowMs - state.lastMutationMs),
        mutationCount: state.mutationCount,
        visibleTextLength: state.visibleTextLength,
        decodedImageCount: state.hasVisibleMedia ? 1 : 0,
        hasVisibleMedia: state.hasVisibleMedia,
        isSkeletonOnly: state.isSkeletonOnly,
        hasMeaningfulContent,
        substantialSsrContent: state.substantialSsrContent,
      };
      return Promise.resolve(snap);
    },
    runLightNudge: nudgeSpy,
    dismissSoftModals: () => Promise.resolve(0),
    runScrollStep(config: TrafficScrollStepConfig) {
      scrollSteps += 1;
      if (state.virtualEvictAtStep && scrollSteps >= state.virtualEvictAtStep) {
        const res: TrafficScrollStepResult = {
          status: 'virtual_evict',
          containerKind: state.containerKind,
          currentY: state.scrollY,
          scrollHeight: state.scrollHeight,
          viewportHeight: 900,
        };
        return Promise.resolve(res);
      }
      state.scrollY = Math.min(state.scrollY + config.stepPx, state.scrollHeight);
      const atBottom = state.scrollY + 900 >= state.scrollHeight - 40;
      const res: TrafficScrollStepResult = {
        status:
          state.scrollY >= config.maxTotalPx ? 'pixel_cap' : atBottom ? 'at_bottom' : 'scrolling',
        containerKind: state.containerKind,
        currentY: state.scrollY,
        scrollHeight: state.scrollHeight,
        viewportHeight: 900,
      };
      return Promise.resolve(res);
    },
    runScrollReset: resetSpy,
    getCurrentUrl: () => state.url,
    isDestroyed: () => false,
    getNetworkSnapshot: () => tracker.getSnapshot(),
    nowMs: () => state.nowMs,
    sleep: (ms) => {
      advanceTo(state.nowMs + ms);
      return Promise.resolve();
    },
  };

  return { state, tracker, driver, nudgeSpy, resetSpy };
}

describe('SPA Readiness 8-Archetype Golden Benchmark Suite', () => {
  const specs = getDefaultSiteSpecs();

  it('Archetype 1 (Fast SSR Article): exits via fast_ssr in 180ms without 500ms slow-site tax', async () => {
    const { driver, state } = createSimHarness({
      visibleTextLength: 1_500,
      substantialSsrContent: true,
    });
    const res = await settleViewportZero({ driver, pageUrl: state.url, siteSpecs: specs });
    expect(res.ok).toBe(true);
    expect(res.exitReason).toBe('fast_ssr');
    expect(state.nowMs).toBeLessThanOrEqual(200);
  });

  it('Archetype 2 (Explicit SiteSpec Ready): exits via spec_ready in 180ms even with background XHR', async () => {
    const { driver, state, tracker } = createSimHarness({
      url: 'https://mp.weixin.qq.com/s/test-article',
      visibleTextLength: 900,
      explicitReady: true,
    });
    tracker.onRequestStart?.({
      id: 1,
      url: 'https://mp.weixin.qq.com/api/recommend',
      method: 'GET',
      resourceType: 'xhr',
      timestampMs: 0,
    });
    const res = await settleViewportZero({ driver, pageUrl: state.url, siteSpecs: specs });
    expect(res.ok).toBe(true);
    expect(res.exitReason).toBe('spec_ready');
    expect(res.spec.id).toBe('weixin');
    expect(state.nowMs).toBeLessThanOrEqual(200);
  });

  it('Archetype 3 (X.com CSR Splash -> JS Chunk -> CPU gap -> GraphQL XHR -> Tweet): waits cleanly without premature capture', async () => {
    let phase = 0;
    const { driver, state } = createSimHarness(
      {
        url: 'https://x.com/Vincent_AINotes/status/2127281337157767573',
        visibleTextLength: 0,
        isSkeletonOnly: true,
      },
      (now, s, tr) => {
        if (phase === 0 && now >= 100) {
          phase = 1;
          tr.onRequestStart?.({
            id: 1,
            url: 'https://abs.twimg.com/responsive-web/client-web/main.js',
            method: 'GET',
            resourceType: 'script',
            timestampMs: now,
          });
        } else if (phase === 1 && now >= 500) {
          phase = 2;
          tr.onRequestEnd?.({
            id: 1,
            url: 'https://abs.twimg.com/responsive-web/client-web/main.js',
            timestampMs: now,
          });
        } else if (phase === 2 && now >= 650) {
          // 150ms JS execution CPU gap before GraphQL XHR fires
          phase = 3;
          tr.onRequestStart?.({
            id: 2,
            url: 'https://x.com/i/api/graphql/TweetResultByRestId',
            method: 'GET',
            resourceType: 'xhr',
            timestampMs: now,
          });
        } else if (phase === 3 && now >= 1_400) {
          phase = 4;
          tr.onRequestEnd?.({
            id: 2,
            url: 'https://x.com/i/api/graphql/TweetResultByRestId',
            timestampMs: now,
          });
          s.isSkeletonOnly = false;
          s.visibleTextLength = 180;
          s.hasVisibleMedia = true;
          s.lastMutationMs = now;
          s.mutationCount += 1;
        }
      },
    );

    const res = await settleViewportZero({ driver, pageUrl: state.url, siteSpecs: specs });
    expect(res.ok).toBe(true);
    expect(res.exitReason).toBe('quiescence');
    expect(res.visibleTextLength).toBe(180);
    expect(state.nowMs).toBeGreaterThanOrEqual(1_850);
    expect(state.nowMs).toBeLessThan(2_500);
  });

  it('Archetype 4 (Skeleton Screen SPA): holds during skeleton until XHR mounts real content', async () => {
    let phase = 0;
    const { driver, state } = createSimHarness(
      { visibleTextLength: 5, isSkeletonOnly: true },
      (now, s, tr) => {
        if (phase === 0 && now >= 50) {
          phase = 1;
          tr.onRequestStart?.({
            id: 41,
            url: 'https://spa.example.com/api/article/1',
            method: 'GET',
            resourceType: 'xhr',
            timestampMs: now,
          });
        } else if (phase === 1 && now >= 900) {
          phase = 2;
          tr.onRequestEnd?.({
            id: 41,
            url: 'https://spa.example.com/api/article/1',
            timestampMs: now,
          });
          s.isSkeletonOnly = false;
          s.visibleTextLength = 320;
          s.lastMutationMs = now;
        }
      },
    );
    const res = await settleViewportZero({ driver, pageUrl: state.url, siteSpecs: specs });
    expect(res.ok).toBe(true);
    expect(res.exitReason).toBe('quiescence');
    expect(state.nowMs).toBeGreaterThanOrEqual(1_350);
  });

  it('Archetype 5 (WebSocket-Driven Doc): 0 HTTP XHR inflight, held by DOM mutations until WS stream settles', async () => {
    let nextWsPushMs = 200;
    const { driver, state } = createSimHarness(
      { visibleTextLength: 20, lastMutationMs: 0 },
      (now, s) => {
        while (nextWsPushMs <= 1_800 && now >= nextWsPushMs) {
          s.visibleTextLength += 40;
          s.lastMutationMs = nextWsPushMs;
          s.mutationCount += 1;
          nextWsPushMs += 200;
        }
      },
    );
    const res = await settleViewportZero({ driver, pageUrl: state.url, siteSpecs: specs });
    expect(res.ok).toBe(true);
    expect(res.exitReason).toBe('quiescence');
    expect(state.nowMs).toBeGreaterThanOrEqual(2_250);
    expect(res.visibleTextLength).toBeGreaterThanOrEqual(300);
  });

  it('Archetype 6 (Noisy SSE + Analytics Dashboard): exempts SSE/beacons and exits without hitting deadline', async () => {
    let sseStarted = false;
    let nextBeaconId = 100;
    const { driver, state, tracker } = createSimHarness(
      { visibleTextLength: 80, lastMutationMs: 0 },
      (now, _s, tr) => {
        if (!sseStarted && now >= 100) {
          sseStarted = true;
          tr.onRequestStart?.({
            id: 50,
            url: 'https://dash.example.com/events',
            method: 'GET',
            resourceType: 'xhr',
            timestampMs: now,
          });
          tr.onResponseHeaders?.({
            id: 50,
            url: 'https://dash.example.com/events',
            statusCode: 200,
            contentType: 'text/event-stream',
            timestampMs: now,
          });
        }
        if (now % 200 === 0) {
          const id = nextBeaconId++;
          tr.onRequestStart?.({
            id,
            url: 'https://www.google-analytics.com/g/collect',
            method: 'POST',
            resourceType: 'xhr',
            timestampMs: now,
          });
        }
      },
    );
    const res = await settleViewportZero({ driver, pageUrl: state.url, siteSpecs: specs });
    expect(res.ok).toBe(true);
    expect(res.exitReason).toBe('quiescence');
    expect(state.nowMs).toBeLessThan(1_200);
    expect(tracker.getSnapshot().exemptedCount).toBeGreaterThan(0);
  });

  it('Archetype 7 (Internal Scroller + Virtual-List Eviction): stops on virtual_evict and settles top re-mount', async () => {
    let remountTriggered = false;
    const { driver, state } = createSimHarness(
      {
        containerKind: 'element',
        scrollHeight: 4_000,
        virtualEvictAtStep: 3,
      },
      (now, s) => {
        if (s.scrollY === 0 && !remountTriggered && now > 250) {
          remountTriggered = true;
          s.lastMutationMs = now;
        }
      },
    );

    const scrollSummary = await runBudgetedTrafficScroll({
      driver,
      scrollPreset: 'default',
      hardDeadlineMs: 20_000,
    });
    expect(scrollSummary.containerKind).toBe('element');
    expect(scrollSummary.exitReason).toBe('virtual_evict');
    expect(scrollSummary.steps).toBe(3);

    const post = await settlePostScrollTop({
      driver,
      spec: specs.find((s) => s.id === 'generic')!,
      hardDeadlineMs: 20_000,
    });
    expect(['top_stable', 'quiescence']).toContain(post.exitReason);
    expect(state.scrollY).toBe(0);
  });

  it('Archetype 8 (Dead Empty Shell): triggers 1 light nudge, fails fast at deadline with empty_shell, and flags empty snapshot', async () => {
    const { driver, state, nudgeSpy } = createSimHarness({
      visibleTextLength: 0,
      hasVisibleMedia: false,
      isSkeletonOnly: true,
    });
    const res = await settleViewportZero({ driver, pageUrl: state.url, siteSpecs: specs });
    expect(res.ok).toBe(false);
    expect(res.exitReason).toBe('empty_shell');
    expect(nudgeSpy).toHaveBeenCalledTimes(1);
    expect(state.nowMs).toBeGreaterThanOrEqual(12_000);

    expect(
      isCapturedSnapshotEmptyShell(
        '<!doctype html><html><head><title>X</title></head><body><div id="loading-x-anim-svgs"></div></body></html>',
        0,
      ),
    ).toBe(true);
    expect(isCapturedSnapshotEmptyShell('<html><body><p>Rendered text</p></body></html>', 0)).toBe(
      false,
    );
  });

  it('executes every serialized capture-engine browser script inside an isolated Node VM without ReferenceError', () => {
    const parser = new DOMParser();
    const document = parser.parseFromString(
      '<!doctype html><html><head><title>Article</title></head><body><article><h1>Hello World</h1><p>' +
        'Meaningful rendered paragraph text for isolated script check. '.repeat(4) +
        '</p><img loading="lazy" src="https://cdn.example.com/p.png" /></article></body></html>',
      'text/html',
    );
    Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
    Object.defineProperty(document.body, 'scrollHeight', { value: 2400, configurable: true });
    const sandboxWin = {
      location: { href: 'https://blog.example.com/p/1', pathname: '/p/1' },
      innerHeight: 900,
      innerWidth: 1280,
      scrollTo: vi.fn(),
      scrollBy: vi.fn(),
      dispatchEvent: vi.fn(),
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', overflowY: 'auto' }),
    };
    const ctx = {
      document,
      window: sandboxWin,
      URL,
      Set,
      Array,
      Number,
      RegExp,
      Boolean,
      Date,
      Math,
      Event: class FakeEvent {
        constructor(public readonly type: string) {}
      },
    };

    const spec = matchSiteSpecForCapture('https://blog.example.com/p/1');
    const probeRes = vm.runInNewContext(buildProbeScript(spec), ctx) as PageProbeResult;
    expect(probeRes.contentReady).toBe(true);

    const loginDoc = parser.parseFromString(
      '<!doctype html><html><body></body></html>',
      'text/html',
    );
    const loginSpec = matchSiteSpecForCapture('https://x.com/i/flow/login');
    const loginRes = vm.runInNewContext(buildProbeScript(loginSpec), {
      ...ctx,
      document: loginDoc,
      window: { location: { href: 'https://x.com/i/flow/login', pathname: '/i/flow/login' } },
    }) as PageProbeResult;
    expect(loginRes.gate).toEqual({ kind: 'login_wall', reason: 'path:/i/flow/login' });

    const sensorRes = vm.runInNewContext(buildDomActivityScript(), ctx) as DomActivitySnapshot;
    expect(sensorRes.hasMeaningfulContent).toBe(true);
    expect(sensorRes.substantialSsrContent).toBe(true);

    expect(vm.runInNewContext(buildLightNudgeScript(), ctx)).toBe(true);

    const scrollRes = vm.runInNewContext(
      buildTrafficScrollStepScript({ init: true, stepPx: 800, maxTotalPx: 16_000 }),
      ctx,
    ) as TrafficScrollStepResult;
    expect(scrollRes.containerKind).toBe('window');
    expect(scrollRes.status).toBe('scrolling');

    expect(vm.runInNewContext(buildTrafficScrollResetScript(true), ctx)).toBe(true);
  });
});
