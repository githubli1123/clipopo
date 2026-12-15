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
  scrollTo(x: number, y: number): void;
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

  let step = 0;
  let y = 0;
  while (step < maxSteps) {
    const scrollHeight = doc.body.scrollHeight || 0;
    if (y >= scrollHeight) {
      break;
    }
    win.scrollTo(0, y);
    if (config.scrollDelayMs > 0) {
      await wait(config.scrollDelayMs);
    }
    y += stepPx;
    step++;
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
