import type { ClipDocMeta, RuleMetaSelectors } from './types.js';

type JsonLdObject = Record<string, unknown>;

function isRecord(value: unknown): value is JsonLdObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function firstMeta(doc: Document, selectors: readonly string[]): string | null {
  for (const sel of selectors) {
    try {
      const el = doc.querySelector(sel);
      const val = el?.getAttribute('content') ?? el?.getAttribute('datetime') ?? el?.textContent;
      if (val && val.trim()) {
        return val.trim();
      }
    } catch {
      // Ignore invalid selector
    }
  }
  return null;
}

function ruleSelector(doc: Document, sel?: string): string | null {
  if (!sel) {
    return null;
  }
  try {
    const val = doc.querySelector(sel)?.textContent?.trim();
    return val || null;
  } catch {
    return null;
  }
}

function extractJsonLdScript(rawJson: string): JsonLdObject[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  const out: JsonLdObject[] = [];
  const items = Array.isArray(parsed) ? parsed : isRecord(parsed) ? [parsed] : [];
  for (const obj of items) {
    if (!isRecord(obj)) {
      continue;
    }
    out.push(obj);
    const graph = obj['@graph'];
    if (!Array.isArray(graph)) {
      continue;
    }
    for (const entry of graph) {
      if (isRecord(entry)) {
        out.push(entry);
      }
    }
  }
  return out;
}

function collectJsonLdObjects(doc: Document): JsonLdObject[] {
  const out: JsonLdObject[] = [];
  for (const script of Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))) {
    out.push(...extractJsonLdScript(script.textContent ?? ''));
  }
  return out;
}

function extractAuthorName(author: unknown): string | null {
  if (typeof author === 'string') {
    return author.trim() || null;
  }
  if (isRecord(author) && typeof author['name'] === 'string') {
    return author['name'].trim() || null;
  }
  return null;
}

function fromJsonLd(doc: Document): Partial<ClipDocMeta> {
  const article = collectJsonLdObjects(doc).find((o) => {
    const rawType = o['@type'];
    const joined = Array.isArray(rawType)
      ? rawType.filter((t): t is string => typeof t === 'string').join(',')
      : typeof rawType === 'string'
        ? rawType
        : '';
    return /Article|NewsArticle|BlogPosting|Posting|TechArticle/i.test(joined);
  });
  if (!article) {
    return {};
  }

  let author: string | undefined;
  const rawAuthor = article['author'];
  if (Array.isArray(rawAuthor)) {
    const joined = rawAuthor.map(extractAuthorName).filter(Boolean).join(', ');
    author = joined || undefined;
  } else if (rawAuthor !== undefined) {
    author = extractAuthorName(rawAuthor) ?? undefined;
  }

  const published =
    typeof article['datePublished'] === 'string' && article['datePublished'].trim()
      ? article['datePublished'].trim()
      : undefined;

  return { author, published };
}

function stripTitleSuffix(title: string, siteName?: string): string {
  if (!siteName) {
    return title;
  }
  for (const sep of [' - ', ' · ', ' | ', '｜', '—']) {
    if (title.endsWith(sep + siteName)) {
      return title.slice(0, title.length - sep.length - siteName.length).trim();
    }
  }
  return title;
}

export function extractMetadata(
  doc: Document,
  metaSelectors: RuleMetaSelectors | undefined,
  baseURI: string,
): ClipDocMeta {
  const ld = fromJsonLd(doc);
  const rm = metaSelectors ?? {};
  let host = '';
  try {
    host = new URL(baseURI).hostname;
  } catch {
    // Ignore invalid baseURI
  }

  const docTitle = doc.querySelector('title')?.textContent?.trim() ?? '';
  const siteName = firstMeta(doc, ['meta[property="og:site_name"]']) ?? undefined;
  const strippedDocTitle = stripTitleSuffix(docTitle, siteName) || null;

  const title =
    ruleSelector(doc, rm.title) ??
    firstMeta(doc, ['meta[property="og:title"]', 'meta[name="twitter:title"]']) ??
    strippedDocTitle ??
    (doc.querySelector('h1')?.textContent?.trim() || null) ??
    host;

  const author =
    ruleSelector(doc, rm.author) ??
    firstMeta(doc, [
      'meta[name="author"]',
      'meta[property="article:author"]',
      'meta[name="twitter:creator"]',
    ]) ??
    ld.author;

  const published =
    ruleSelector(doc, rm.published) ??
    firstMeta(doc, [
      'meta[property="article:published_time"]',
      'meta[name="date"]',
      'meta[itemprop="datePublished"]',
      'time[datetime]',
    ]) ??
    ld.published;

  return {
    title: title || host,
    author: author ?? undefined,
    published: published ?? undefined,
  };
}
