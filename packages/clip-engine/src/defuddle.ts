import Defuddle from 'defuddle';
import { absolutizeUrls, imgSrcFallback, parseDoc } from './clean.js';
import { extractMetadata } from './metadata.js';
import type { ClipDocMeta } from './types.js';

export function genericExtract(
  html: string,
  url: string,
): { readonly blocksSource: Element; readonly meta: ClipDocMeta } | null {
  const metaDoc = parseDoc(html);
  const metaBase = extractMetadata(metaDoc, null, url);
  const workDoc = parseDoc(html);

  try {
    if (workDoc.documentElement) {
      imgSrcFallback(workDoc.documentElement);
    }

    const defuddle = new Defuddle(workDoc, { url, useAsync: false });
    const result = defuddle.parse();
    if (!result?.content?.trim()) {
      return null;
    }

    const contentDoc = parseDoc(result.content);
    const container = contentDoc.body ?? contentDoc.documentElement;
    if (!container) {
      return null;
    }

    const textLen = (container.textContent ?? '').replace(/\s+/g, '').length;
    const hasVisual = Boolean(container.querySelector('img, table, code, pre'));
    if (textLen < 60 && !hasVisual) {
      return null;
    }

    imgSrcFallback(container);
    absolutizeUrls(container, url);

    const meta: ClipDocMeta = {
      title: result.title?.trim() || metaBase.title,
      author: result.author?.trim() || metaBase.author,
      published: result.published?.trim() || metaBase.published,
    };

    return { blocksSource: container, meta };
  } catch {
    return null;
  }
}
