export interface SrcsetEntry {
  readonly url: string;
  readonly w?: number;
  readonly x?: number;
}

const TARGET_WIDTH = 1600;

/** Parse a srcset attribute; abort on data: URLs whose embedded commas cannot be safely split. */
export function parseSrcset(srcset: string): SrcsetEntry[] | null {
  const s = (srcset ?? '').trim();
  if (!s || s.includes('data:')) {
    return null;
  }
  const entries: SrcsetEntry[] = [];
  for (const part of s.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const [url = '', ...descs] = trimmed.split(/\s+/);
    if (!url) {
      continue;
    }
    let w: number | undefined;
    let x: number | undefined;
    for (const d of descs) {
      if (/^(\d+(\.\d+)?)w$/i.test(d)) {
        w = Number.parseFloat(d);
      } else if (/^(\d+(\.\d+)?)x$/i.test(d)) {
        x = Number.parseFloat(d);
      }
    }
    entries.push({ url, w, x });
  }
  return entries;
}

/** Pick the best candidate URL from srcset entries (raw unabsolutized URL). */
export function pickBest(entries: readonly SrcsetEntry[]): string | null {
  const first = entries[0];
  if (!first) {
    return null;
  }

  const withW = entries.filter((e) => e.w !== undefined);
  if (withW.length > 0 && withW[0]) {
    const best = withW.reduce((a, b) =>
      Math.abs((b.w ?? 0) - TARGET_WIDTH) < Math.abs((a.w ?? 0) - TARGET_WIDTH) ? b : a,
    );
    return best.url;
  }

  const withX = entries.filter((e) => e.x !== undefined);
  if (withX.length > 0) {
    const ok = withX.filter((e) => (e.x ?? 0) <= 2);
    const pool = ok.length > 0 ? ok : withX;
    const initial = pool[0];
    if (initial) {
      const best = pool.reduce((a, b) => ((b.x ?? 0) > (a.x ?? 0) ? b : a), initial);
      return best.url;
    }
  }

  return first.url;
}

export function bestFromSrcset(srcset: string): string | null {
  const entries = parseSrcset(srcset);
  return entries ? pickBest(entries) : null;
}

/** Resolve the preferred image URL from <picture> sources, img srcset, or img src. */
export function pickImgUrl(img: Element): string | null {
  const entries: SrcsetEntry[] = [];
  const picture = img.closest('picture');
  if (picture) {
    for (const source of Array.from(picture.querySelectorAll('source'))) {
      const parsed = parseSrcset(source.getAttribute('srcset') ?? '');
      if (parsed) {
        entries.push(...parsed);
      }
    }
  }
  const own = parseSrcset(img.getAttribute('srcset') ?? '');
  if (own) {
    entries.push(...own);
  }
  if (entries.length > 0) {
    const best = pickBest(entries);
    if (best) {
      return best;
    }
  }
  const src = img.getAttribute('src');
  if (src && src.trim() && !src.startsWith('data:')) {
    return src;
  }
  return null;
}
