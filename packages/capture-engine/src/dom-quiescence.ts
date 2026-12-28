export interface DomActivitySnapshot {
  readonly nowMs: number;
  readonly readyState: string;
  readonly domQuietForMs: number;
  readonly mutationCount: number;
  readonly visibleTextLength: number;
  readonly decodedImageCount: number;
  readonly hasVisibleMedia: boolean;
  readonly isSkeletonOnly: boolean;
  readonly hasMeaningfulContent: boolean;
  readonly substantialSsrContent: boolean;
}

export interface DomSensorWindowLike {
  readonly MutationObserver?: typeof MutationObserver;
  readonly PerformanceObserver?: typeof PerformanceObserver;
  getComputedStyle?(el: Element): {
    readonly display?: string;
    readonly visibility?: string;
    readonly overflowY?: string;
  };
  scrollBy?(x: number, y: number): void;
  scrollTo?(x: number, y: number): void;
  dispatchEvent?(event: Event): boolean;
  __clipopoDomSensor?: {
    docRoot: Element | null;
    installedAtMs: number;
    lastMutationAtMs: number;
    lastLongTaskEndMs: number;
    mutationCount: number;
    mutationObserver?: MutationObserver;
    perfObserver?: PerformanceObserver;
  };
}

export function runDomActivitySensor(doc: Document, win: DomSensorWindowLike): DomActivitySnapshot {
  const nowMs = Date.now();
  const IGNORED_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'SVG',
    'HEAD',
    'META',
    'LINK',
  ]);
  const rootEl = doc.documentElement;

  const isMeaningfulNode = (node: Node): boolean => {
    if (node.nodeType === 3) return (node.textContent || '').trim().length > 0;
    if (node.nodeType !== 1) return false;
    const tag = ((node as Element).tagName || '').toUpperCase();
    return !IGNORED_TAGS.has(tag);
  };

  const isRecordMeaningful = (rec: MutationRecord): boolean => {
    if (rec.type === 'attributes') {
      return !(rec.attributeName || '').startsWith('data-clipopo-');
    }
    if (rec.type === 'characterData') {
      const parentTag = (rec.target.parentElement?.tagName || '').toUpperCase();
      return !IGNORED_TAGS.has(parentTag);
    }
    for (const n of Array.from(rec.addedNodes)) {
      if (isMeaningfulNode(n)) return true;
    }
    for (const n of Array.from(rec.removedNodes)) {
      if (isMeaningfulNode(n)) return true;
    }
    return false;
  };

  let sensor = win.__clipopoDomSensor;
  if (!sensor || sensor.docRoot !== rootEl) {
    try {
      sensor?.mutationObserver?.disconnect();
      sensor?.perfObserver?.disconnect();
    } catch {
      // Ignore cleanup errors across navigations
    }
    const nextState: NonNullable<DomSensorWindowLike['__clipopoDomSensor']> = {
      docRoot: rootEl,
      installedAtMs: nowMs,
      lastMutationAtMs: nowMs,
      lastLongTaskEndMs: 0,
      mutationCount: 0,
    };
    if (rootEl && typeof win.MutationObserver === 'function') {
      try {
        const obs = new win.MutationObserver((records) => {
          if (records.some((rec) => isRecordMeaningful(rec))) {
            nextState.lastMutationAtMs = Date.now();
            nextState.mutationCount += 1;
          }
        });
        obs.observe(rootEl, { childList: true, subtree: true, characterData: true });
        nextState.mutationObserver = obs;
      } catch {
        // Ignore observer failures in constrained DOMs
      }
    }
    if (typeof win.PerformanceObserver === 'function') {
      try {
        const perfObs = new win.PerformanceObserver((list) => {
          if (list.getEntries().length > 0) {
            nextState.lastLongTaskEndMs = Date.now();
          }
        });
        perfObs.observe({ entryTypes: ['longtask'] });
        nextState.perfObserver = perfObs;
      } catch {
        // Ignore unsupported longtask entryTypes
      }
    }
    win.__clipopoDomSensor = nextState;
    sensor = nextState;
  }

  const isHidden = (el: Element): boolean => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
    if (typeof win.getComputedStyle === 'function') {
      const st = win.getComputedStyle(el);
      if (st.display === 'none') return true;
      return st.visibility === 'hidden' && el.id !== 'js_content';
    }
    const inline = (el.getAttribute('style') || '').toLowerCase();
    if (/display\s*:\s*none/.test(inline)) return true;
    return /visibility\s*:\s*hidden/.test(inline) && el.id !== 'js_content';
  };

  const hasHiddenAncestor = (el: Element, stopAt: Element | null): boolean => {
    let cur: Element | null = el;
    while (cur && cur !== stopAt) {
      const tag = (cur.tagName || '').toUpperCase();
      if (IGNORED_TAGS.has(tag) || isHidden(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const collectText = (root: Element | null): number => {
    if (!root) return 0;
    let count = 0;
    const stack: Node[] = [root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      if (node.nodeType === 3) {
        count += (node.textContent || '').replace(/\s+/g, '').length;
        continue;
      }
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      const tag = (el.tagName || '').toUpperCase();
      if (IGNORED_TAGS.has(tag) || isHidden(el)) continue;
      const kids = el.childNodes;
      for (let i = kids.length - 1; i >= 0; i--) {
        const child = kids[i];
        if (child) stack.push(child);
      }
    }
    return count;
  };

  let decodedImageCount = 0;
  let hasVisibleMedia = false;
  if (doc.body) {
    for (const el of Array.from(doc.body.querySelectorAll('img, video, audio, canvas, iframe'))) {
      if (hasHiddenAncestor(el, doc.body)) continue;
      const tag = (el.tagName || '').toUpperCase();
      if (tag === 'IMG') {
        const imgProp = el as unknown as {
          currentSrc?: string;
          complete?: boolean;
          naturalWidth?: number;
        };
        const lazySrc =
          el.getAttribute('data-src') ||
          el.getAttribute('data-original') ||
          el.getAttribute('data-actualsrc');
        const src = (imgProp.currentSrc || el.getAttribute('src') || lazySrc || '').trim();
        if (!src) continue;
        const w = Number.parseInt(el.getAttribute('width') || '', 10);
        const h = Number.parseInt(el.getAttribute('height') || '', 10);
        const tiny = !lazySrc && Number.isFinite(w) && Number.isFinite(h) && w <= 1 && h <= 1;
        if (tiny) continue;
        hasVisibleMedia = true;
        if ((imgProp.complete && (imgProp.naturalWidth ?? 0) > 1) || lazySrc) {
          decodedImageCount += 1;
        }
        continue;
      }
      if (tag === 'IFRAME') {
        const src = (el.getAttribute('src') || '').toLowerCase();
        if (src.includes('challenges.cloudflare.com')) continue;
        const w = Number.parseInt(el.getAttribute('width') || '', 10);
        const h = Number.parseInt(el.getAttribute('height') || '', 10);
        if (Number.isFinite(w) && Number.isFinite(h) && w === 0 && h === 0) continue;
        hasVisibleMedia = true;
        continue;
      }
      hasVisibleMedia = true;
    }
  }

  const visibleTextLength = collectText(doc.body);
  const SKELETON_SEL =
    '[aria-busy="true"], [role="progressbar"], #loading-x-anim-svgs, #placeholder, [class*="skeleton"], [class*="Skeleton"], [class*="shimmer"], [class*="Shimmer"]';
  let isSkeletonOnly = false;
  if (doc.body && !hasVisibleMedia && visibleTextLength < 20) {
    try {
      for (const el of Array.from(doc.body.querySelectorAll(SKELETON_SEL))) {
        if (!hasHiddenAncestor(el, doc.body)) {
          isSkeletonOnly = true;
          break;
        }
      }
    } catch {
      isSkeletonOnly = false;
    }
  }

  const hasMeaningfulContent = (visibleTextLength > 0 || hasVisibleMedia) && !isSkeletonOnly;
  let mainHasContent = false;
  if (!isSkeletonOnly && (visibleTextLength >= 40 || hasVisibleMedia)) {
    try {
      mainHasContent = Boolean(doc.querySelector('article, main, [role="main"]'));
    } catch {
      mainHasContent = false;
    }
  }
  const substantialSsrContent = !isSkeletonOnly && (visibleTextLength >= 120 || mainHasContent);
  const lastActivityMs = Math.max(sensor.lastMutationAtMs, sensor.lastLongTaskEndMs);

  return {
    nowMs,
    readyState: doc.readyState || 'loading',
    domQuietForMs: Math.max(0, nowMs - lastActivityMs),
    mutationCount: sensor.mutationCount,
    visibleTextLength,
    decodedImageCount,
    hasVisibleMedia,
    isSkeletonOnly,
    hasMeaningfulContent,
    substantialSsrContent,
  };
}

export function runLightNudge(doc: Document, win: DomSensorWindowLike): boolean {
  try {
    for (const img of Array.from(doc.querySelectorAll('img[loading="lazy"]'))) {
      img.setAttribute('loading', 'eager');
    }
    win.scrollBy?.(0, 120);
    win.scrollTo?.(0, 0);
    if (typeof win.dispatchEvent === 'function' && typeof Event === 'function') {
      win.dispatchEvent(new Event('scroll'));
      win.dispatchEvent(new Event('resize'));
    }
  } catch {
    // Ignore nudge errors on constrained windows
  }
  return true;
}

export function buildDomActivityScript(): string {
  return `(${runDomActivitySensor.toString()})(document, window)`;
}

export function buildLightNudgeScript(): string {
  return `(${runLightNudge.toString()})(document, window)`;
}
