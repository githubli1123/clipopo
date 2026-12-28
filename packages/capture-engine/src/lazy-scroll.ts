import type { DomSensorWindowLike } from './dom-quiescence.js';
import { resolveCaptureOptions } from './profiles.js';
import type { CaptureOptions } from './types.js';

export interface LazyScrollConfig {
  readonly lazyScroll: boolean;
  readonly scrollStepPx: number;
  readonly scrollDelayMs: number;
  readonly maxScrollSteps: number;
  readonly settleMs: number;
}

export interface LazyScrollWindowLike {
  readonly innerHeight?: number;
  readonly innerWidth?: number;
  scrollTo(x: number, y: number): void;
  getComputedStyle?(el: Element): {
    readonly overflowY?: string;
    readonly display?: string;
    readonly visibility?: string;
  };
}

export interface TrafficScrollStepConfig {
  readonly init: boolean;
  readonly stepPx: number;
  readonly maxTotalPx: number;
}

export type TrafficScrollStepStatus = 'scrolling' | 'at_bottom' | 'virtual_evict' | 'pixel_cap';

export interface TrafficScrollStepResult {
  readonly status: TrafficScrollStepStatus;
  readonly containerKind: 'window' | 'element';
  readonly currentY: number;
  readonly scrollHeight: number;
  readonly viewportHeight: number;
}

export interface TrafficScrollWindowLike extends LazyScrollWindowLike {
  __clipopoDomSensor?: DomSensorWindowLike['__clipopoDomSensor'];
  __clipopoScrollDriver?: {
    containerKind: 'window' | 'element';
    containerEl: Element | null;
    currentY: number;
    topAnchors: Element[];
  };
}

export function runTrafficScrollStep(
  doc: Document,
  win: TrafficScrollWindowLike,
  config: TrafficScrollStepConfig,
): TrafficScrollStepResult {
  const viewportHeight = win.innerHeight || doc.documentElement?.clientHeight || 900;
  const viewportWidth = win.innerWidth || doc.documentElement?.clientWidth || 1280;

  const promoteLazyImages = (): void => {
    for (const img of Array.from(doc.querySelectorAll('img[loading="lazy"]'))) {
      img.setAttribute('loading', 'eager');
    }
  };

  const resolveContainer = (): { kind: 'window' | 'element'; el: Element | null } => {
    const root = doc.scrollingElement || doc.documentElement || doc.body;
    const rootOverflow = root && win.getComputedStyle ? win.getComputedStyle(root).overflowY : '';
    const bodyOverflow =
      doc.body && win.getComputedStyle ? win.getComputedStyle(doc.body).overflowY : '';
    const rootLocked =
      rootOverflow === 'hidden' ||
      rootOverflow === 'clip' ||
      bodyOverflow === 'hidden' ||
      bodyOverflow === 'clip';
    const rootHeight = Math.max(
      root?.scrollHeight || 0,
      doc.documentElement?.scrollHeight || 0,
      doc.body?.scrollHeight || 0,
    );
    if (!rootLocked && rootHeight > viewportHeight + 80) {
      return { kind: 'window', el: null };
    }
    if (typeof win.getComputedStyle !== 'function' || !doc.body) {
      return { kind: 'window', el: null };
    }
    let bestEl: Element | null = null;
    let bestArea = 0;
    let bestScrollHeight = 0;
    const minArea = viewportWidth * viewportHeight * 0.25;
    for (const el of Array.from(
      doc.body.querySelectorAll('main, [role="main"], article, div, section'),
    )) {
      const style = win.getComputedStyle(el);
      if (style.display === 'none') continue;
      const oy = style.overflowY || '';
      if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
      const elBox = el as unknown as {
        clientWidth?: number;
        clientHeight?: number;
        scrollHeight?: number;
      };
      const ch = elBox.clientHeight || 0;
      const cw = elBox.clientWidth || 0;
      const sh = elBox.scrollHeight || 0;
      const area = cw * ch;
      if (sh <= ch + 80 || area < minArea) continue;
      if (area > bestArea || (area === bestArea && sh > bestScrollHeight)) {
        bestEl = el;
        bestArea = area;
        bestScrollHeight = sh;
      }
    }
    return bestEl ? { kind: 'element', el: bestEl } : { kind: 'window', el: null };
  };

  const collectTopAnchors = (container: Element | null): Element[] => {
    const root = container || doc.body;
    if (!root) return [];
    const anchors: Element[] = [];
    for (const el of Array.from(
      root.querySelectorAll('article, [data-testid="cellInnerDiv"], h1, h2, p, li, blockquote'),
    )) {
      if (el.closest('header, nav, [role="navigation"]')) continue;
      const textLen = (el.textContent || '').replace(/\s+/g, '').length;
      if (textLen === 0 && !el.querySelector('img, video')) continue;
      const rectFn = (el as { getBoundingClientRect?: () => { top: number; height: number } })
        .getBoundingClientRect;
      if (typeof rectFn === 'function') {
        const rect = rectFn.call(el);
        if (rect.height > 0 && (rect.top < -200 || rect.top > viewportHeight * 1.2)) continue;
      }
      anchors.push(el);
      if (anchors.length >= 3) break;
    }
    return anchors;
  };

  promoteLazyImages();
  let driver = win.__clipopoScrollDriver;
  if (config.init || !driver) {
    const target = resolveContainer();
    driver = {
      containerKind: target.kind,
      containerEl: target.el,
      currentY: 0,
      topAnchors: collectTopAnchors(target.el),
    };
    win.__clipopoScrollDriver = driver;
  }

  const useElement =
    driver.containerKind === 'element' &&
    Boolean(driver.containerEl) &&
    driver.containerEl?.isConnected === true;
  const elTarget = useElement
    ? (driver.containerEl as unknown as {
        scrollTop: number;
        scrollHeight: number;
        clientHeight: number;
      })
    : null;
  const viewH = elTarget ? elTarget.clientHeight || viewportHeight : viewportHeight;
  const scrollHeight = elTarget
    ? elTarget.scrollHeight || 0
    : Math.max(
        doc.scrollingElement?.scrollHeight || 0,
        doc.documentElement?.scrollHeight || 0,
        doc.body?.scrollHeight || 0,
      );
  const curY = elTarget ? Math.max(driver.currentY, elTarget.scrollTop || 0) : driver.currentY;

  if (
    !config.init &&
    curY > viewH &&
    driver.topAnchors.length > 0 &&
    driver.topAnchors.every((el) => !el.isConnected)
  ) {
    return {
      status: 'virtual_evict',
      containerKind: useElement ? 'element' : 'window',
      currentY: curY,
      scrollHeight,
      viewportHeight: viewH,
    };
  }

  const stepPx = Math.max(100, config.stepPx);
  const maxTotalPx = Math.max(stepPx, config.maxTotalPx);
  if (config.init && scrollHeight <= viewH + 40) {
    return {
      status: 'at_bottom',
      containerKind: useElement ? 'element' : 'window',
      currentY: 0,
      scrollHeight,
      viewportHeight: viewH,
    };
  }

  const nextY = Math.min(curY + stepPx, Math.max(0, scrollHeight));
  if (elTarget) {
    elTarget.scrollTop = nextY;
  } else {
    win.scrollTo(0, nextY);
  }
  driver.currentY = nextY;

  const status: TrafficScrollStepStatus =
    nextY >= maxTotalPx
      ? 'pixel_cap'
      : nextY + viewH >= scrollHeight - 40
        ? 'at_bottom'
        : 'scrolling';

  return {
    status,
    containerKind: useElement ? 'element' : 'window',
    currentY: nextY,
    scrollHeight,
    viewportHeight: viewH,
  };
}

export function runTrafficScrollReset(
  _doc: Document,
  win: TrafficScrollWindowLike,
  cleanupSensor = false,
): boolean {
  const driver = win.__clipopoScrollDriver;
  if (driver?.containerEl && driver.containerEl.isConnected) {
    (driver.containerEl as unknown as { scrollTop: number }).scrollTop = 0;
  }
  win.scrollTo(0, 0);
  delete win.__clipopoScrollDriver;

  if (cleanupSensor && win.__clipopoDomSensor) {
    try {
      win.__clipopoDomSensor.mutationObserver?.disconnect();
      win.__clipopoDomSensor.perfObserver?.disconnect();
    } catch {
      // Ignore cleanup errors
    }
    delete win.__clipopoDomSensor;
  }
  return true;
}

export function buildTrafficScrollStepScript(config: TrafficScrollStepConfig): string {
  return `(${runTrafficScrollStep.toString()})(document, window, ${JSON.stringify(config)})`;
}

export function buildTrafficScrollResetScript(cleanupSensor = false): string {
  return `(${runTrafficScrollReset.toString()})(document, window, ${JSON.stringify(cleanupSensor)})`;
}

export async function runLazyScroll(
  doc: Document,
  win: LazyScrollWindowLike,
  config: LazyScrollConfig,
): Promise<boolean> {
  if (!config.lazyScroll || !doc.body) {
    return true;
  }

  for (const img of Array.from(doc.querySelectorAll('img[loading="lazy"]'))) {
    img.setAttribute('loading', 'eager');
  }

  const stepPx = Math.max(100, config.scrollStepPx);
  const maxSteps = Math.max(1, config.maxScrollSteps);
  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    });

  let scrollEl: { scrollTop: number; scrollHeight: number } | null = null;
  if (typeof win.getComputedStyle === 'function') {
    const viewH = win.innerHeight || doc.documentElement?.clientHeight || 900;
    const rootHeight = Math.max(doc.documentElement?.scrollHeight || 0, doc.body.scrollHeight || 0);
    const bodyOverflow = win.getComputedStyle(doc.body).overflowY || '';
    if (bodyOverflow === 'hidden' || rootHeight <= viewH + 80) {
      for (const el of Array.from(doc.body.querySelectorAll('main, [role="main"], div, section'))) {
        const oy = win.getComputedStyle(el).overflowY || '';
        const box = el as unknown as {
          scrollTop: number;
          scrollHeight: number;
          clientHeight: number;
        };
        if ((oy === 'auto' || oy === 'scroll') && box.scrollHeight > box.clientHeight + 80) {
          scrollEl = box;
          break;
        }
      }
    }
  }

  let step = 0;
  let y = 0;
  while (step < maxSteps) {
    const scrollHeight = scrollEl ? scrollEl.scrollHeight : doc.body.scrollHeight || 0;
    if (y >= scrollHeight) {
      break;
    }
    if (scrollEl) {
      scrollEl.scrollTop = y;
    } else {
      win.scrollTo(0, y);
    }
    if (config.scrollDelayMs > 0) {
      await wait(config.scrollDelayMs);
    }
    y += stepPx;
    step++;
  }

  if (scrollEl) {
    scrollEl.scrollTop = 0;
  }
  win.scrollTo(0, 0);
  if (config.settleMs > 0) {
    await wait(config.settleMs);
  }
  return true;
}

export function buildLazyScrollScript(overrides?: Partial<CaptureOptions>): string {
  const opts = resolveCaptureOptions(overrides);
  const config: LazyScrollConfig = {
    lazyScroll: opts.lazyScroll,
    scrollStepPx: opts.scrollStepPx,
    scrollDelayMs: opts.scrollDelayMs,
    maxScrollSteps: opts.maxScrollSteps,
    settleMs: opts.settleMs,
  };
  return `(${runLazyScroll.toString()})(document, window, ${JSON.stringify(config)})`;
}
