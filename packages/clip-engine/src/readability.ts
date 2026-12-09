import { Readability } from '@mozilla/readability';
import { absolutizeUrls, imgSrcFallback, parseDoc } from './clean.js';
import { extractMetadata } from './metadata.js';
import type { ClipDocMeta } from './types.js';

export function genericExtract(
  html: string,
  url: string,
): { readonly blocksSource: Element; readonly meta: ClipDocMeta } | null {
  const doc = parseDoc(html);
  try {
    const reader = new Readability<Element>(doc.cloneNode(true) as Document, {
      keepClasses: false,
      serializer: (node: Node) => node as Element,
    });
    const result = reader.parse();
    if (!result || !result.content) {
      return null;
    }

    const textLen = (result.textContent ?? '').replace(/\s+/g, '').length;
    const hasVisual = Boolean(
      result.content.querySelector('img') ||
      result.content.querySelector('table') ||
      result.content.querySelector('code'),
    );
    if (textLen < 60 && !hasVisual) {
      return null;
    }

    imgSrcFallback(result.content);
    absolutizeUrls(result.content, url);

    const metaBase = extractMetadata(doc, null, url);
    const meta: ClipDocMeta = {
      title: result.title?.trim() || metaBase.title,
      author: result.byline?.trim() || metaBase.author,
      published: result.publishedTime?.trim() || metaBase.published,
    };

    return { blocksSource: result.content, meta };
  } catch {
    return null;
  }
}
