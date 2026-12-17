import { Defuddle } from 'defuddle/node';
import { imgSrcFallback, parseDoc } from '../clean.js';
import { extractMetadata } from '../metadata.js';
import type { StandardizeOptions, StandardizedOutput, StandardizerEngine } from '../types.js';

const MD_ROOT_ATTR = 'data-clipopo-md-root';

export class DefuddleStandardizer implements StandardizerEngine {
  async standardize(
    doc: Document,
    options: StandardizeOptions,
  ): Promise<StandardizedOutput | null> {
    const root = doc.documentElement;
    if (root) {
      imgSrcFallback(root);
    }

    const baseMeta = extractMetadata(doc, undefined, options.url);
    const strict = options.strictContentSelector === true;

    try {
      const result = await Defuddle(doc, options.url, {
        markdown: false,
        useAsync: false,
        contentSelector: options.contentSelector,
        standardize: true,
        removeExactSelectors: !strict,
        removePartialSelectors: !strict,
        removeLowScoring: !strict,
        removeSmallImages: !strict,
        removeHiddenElements: !strict,
        removeContentPatterns: !strict,
      });

      if (!result?.content?.trim()) {
        return null;
      }

      return {
        contentHtml: result.content,
        meta: {
          title: result.title?.trim() || baseMeta.title,
          author: result.author?.trim() || baseMeta.author,
          published: result.published?.trim() || baseMeta.published,
        },
        extractorType: result.extractorType ?? 'defuddle',
      };
    } catch {
      return null;
    }
  }

  async toMarkdown(html: string, url: string): Promise<string> {
    const wrappedHtml = `<!doctype html><html><head><title></title></head><body><div ${MD_ROOT_ATTR}="1">${html}</div></body></html>`;
    const doc = parseDoc(wrappedHtml);
    const result = await Defuddle(doc, url, {
      markdown: true,
      useAsync: false,
      contentSelector: `[${MD_ROOT_ATTR}]`,
      standardize: false,
      removeExactSelectors: false,
      removePartialSelectors: false,
      removeLowScoring: false,
      removeHiddenElements: false,
      removeSmallImages: false,
      removeContentPatterns: false,
    });
    return (result.content ?? '').trim();
  }
}

export const defaultStandardizer: StandardizerEngine = new DefuddleStandardizer();
