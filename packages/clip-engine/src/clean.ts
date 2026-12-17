import { parseHTML } from 'linkedom';
import { bestFromSrcset, pickImgUrl } from './srcset.js';
import type { SiteCleanConfig } from './types.js';

const SKIP_SCHEME = /^(data:|javascript:|mailto:|tel:|about:|#)/i;
const LAZY_IMG_ATTRS = [
  'data-src',
  'data-original',
  'data-actualsrc',
  'data-original-src',
  'data-backsrc',
] as const;

export function parseDoc(html: string): Document {
  const parsed = parseHTML(html);
  const doc = parsed.document;
  if ((doc.documentElement?.tagName ?? '').toUpperCase() === 'HTML') {
    return doc;
  }
  const wrapped = parseHTML(`<html><head></head><body>${html}</body></html>`);
  return wrapped.document;
}

export function selectContent(doc: Document, contentSelector: string): Element | null {
  try {
    return doc.querySelector(contentSelector);
  } catch {
    return null;
  }
}

function collectKeepElements(container: Element, keep: readonly string[]): Set<Element> {
  const keeps = new Set<Element>();
  for (const sel of keep) {
    try {
      container.querySelectorAll(sel).forEach((el) => keeps.add(el));
    } catch {
      // Ignore invalid selector in keep list
    }
  }
  return keeps;
}

function isProtectedElement(el: Element, keeps: ReadonlySet<Element>): boolean {
  if (keeps.has(el)) {
    return true;
  }
  for (const k of keeps) {
    if (k.contains(el)) {
      return true;
    }
  }
  return false;
}

export function applyRemove(
  container: Element,
  remove: readonly string[],
  keep: readonly string[] = [],
): void {
  const keeps = collectKeepElements(container, keep);
  for (const sel of remove) {
    let els: Element[];
    try {
      els = Array.from(container.querySelectorAll(sel));
    } catch {
      continue;
    }
    for (const el of els) {
      if (!isProtectedElement(el, keeps)) {
        el.remove();
      }
    }
  }
}

function findLazySrc(img: Element): string | null {
  for (const attr of LAZY_IMG_ATTRS) {
    const val = img.getAttribute(attr)?.trim();
    if (val && !val.startsWith('data:')) {
      return val;
    }
    if (attr === 'data-src') {
      const ss = img.getAttribute('srcset');
      if (ss && !ss.includes('data:')) {
        const first = ss.split(',')[0]?.trim().split(/\s+/)[0];
        if (first) {
          return first;
        }
      }
    }
  }
  return null;
}

export function imgSrcFallback(root: Element): number {
  let count = 0;
  for (const img of Array.from(root.querySelectorAll('img'))) {
    const src = img.getAttribute('src')?.trim() ?? '';
    const isPlaceholder = !src || /^(data:|blob:)/i.test(src);
    if (!isPlaceholder) {
      continue;
    }
    const lazy = findLazySrc(img);
    if (lazy) {
      img.setAttribute('src', lazy);
      count++;
    }
  }
  return count;
}

export function resolveUrl(value: string, baseURI: string): string | null {
  const v = (value ?? '').trim();
  if (!v || SKIP_SCHEME.test(v)) {
    return null;
  }
  try {
    return new URL(v, baseURI).href;
  } catch {
    return null;
  }
}

export function absolutizeUrls(root: Element, baseURI: string): void {
  for (const attr of ['src', 'poster', 'data-original-src']) {
    for (const el of Array.from(root.querySelectorAll(`[${attr}]`))) {
      const raw = el.getAttribute(attr) ?? '';
      const abs = resolveUrl(raw, baseURI);
      if (abs) {
        el.setAttribute(attr, abs);
      } else if (!SKIP_SCHEME.test(raw)) {
        el.removeAttribute(attr);
      }
    }
  }

  for (const el of Array.from(root.querySelectorAll('[href]'))) {
    const href = el.getAttribute('href') ?? '';
    if (SKIP_SCHEME.test(href)) {
      continue;
    }
    const abs = resolveUrl(href, baseURI);
    if (abs) {
      el.setAttribute('href', abs);
    }
  }

  for (const img of Array.from(root.querySelectorAll('img'))) {
    const picked = pickImgUrl(img);
    if (picked) {
      const abs = resolveUrl(picked, baseURI);
      if (abs) {
        img.setAttribute('src', abs);
      }
    }
    img.removeAttribute('srcset');
    const picture = img.closest('picture');
    if (picture) {
      picture.replaceWith(img);
    }
  }

  for (const source of Array.from(root.querySelectorAll('source'))) {
    source.remove();
  }

  for (const el of Array.from(root.querySelectorAll('[srcset]'))) {
    const abs = bestFromSrcset(el.getAttribute('srcset') ?? '');
    if (!abs) {
      continue;
    }
    const resolved = resolveUrl(abs, baseURI);
    if (resolved) {
      el.setAttribute('src', resolved);
      el.removeAttribute('srcset');
    }
  }
}

export function cleanContent(root: Element, clean: SiteCleanConfig, baseURI: string): void {
  applyRemove(root, clean.removeSelectors ?? [], clean.keepSelectors ?? []);
  root
    .querySelectorAll(
      'script, noscript, template, style, link, form, input, button, select, textarea, iframe',
    )
    .forEach((el) => el.remove());
  imgSrcFallback(root);
  absolutizeUrls(root, baseURI);
}
