export function textBySelector(doc: Document, selector: string): string | undefined {
  try {
    const text = doc.querySelector(selector)?.textContent?.trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

export function isPlaceholderOrEmpty(src: string | null): boolean {
  const trimmed = (src ?? '').trim();
  return !trimmed || /^(data:|blob:)/i.test(trimmed);
}

export function extractCssBackgroundImageUrls(rawStyle: string | null): string[] {
  if (!rawStyle) return [];
  const urls: string[] = [];
  const re = /url\(\s*['"]?(https?:\/\/[^'")\s]+)['"]?\s*\)/gi;
  let match: RegExpExecArray | null = re.exec(rawStyle);
  while (match) {
    if (match[1]) {
      urls.push(match[1]);
    }
    match = re.exec(rawStyle);
  }
  return urls;
}

export function parseInlinePixelDim(
  rawStyle: string,
  prop: 'width' | 'height',
): number | undefined {
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`, 'i').exec(rawStyle);
  if (!m?.[1]) return undefined;
  const n = Number.parseFloat(m[1]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
