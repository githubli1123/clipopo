import { cleanContent, parseDoc, selectContent } from './clean.js';
import { extractMetadata } from './metadata.js';
import { normalizeContent } from './normalize.js';
import { genericExtract } from './readability.js';
import { frontmatter, renderBlocks } from './render-md.js';
import { selectRule } from './router.js';
import type {
  Block,
  CleanRequest,
  CleanResult,
  CleanRule,
  ClipDocumentOptions,
  ClipDocMeta,
} from './types.js';

function stripDuplicateLeadingTitle(blocks: Block[], title: string): void {
  const first = blocks[0];
  if (
    first &&
    (first.type === 'paragraph' || first.type === 'heading') &&
    first.text.trim() === title.trim()
  ) {
    blocks.shift();
  }
}

function hasUsableContent(blocks: readonly Block[]): boolean {
  const textLength = blocks
    .map((b) =>
      b.type === 'paragraph' || b.type === 'heading' || b.type === 'quote' ? b.text : '',
    )
    .join('')
    .replace(/\s+/g, '').length;
  if (textLength > 0) {
    return true;
  }
  return blocks.some((b) => b.type === 'image' || b.type === 'table' || b.type === 'code');
}

function finalizeResult(
  blocks: Block[],
  meta: ClipDocMeta,
  url: string,
  ruleName: string,
  req: CleanRequest,
  options?: ClipDocumentOptions,
): CleanResult {
  stripDuplicateLeadingTitle(blocks, meta.title);
  if (!hasUsableContent(blocks)) {
    return {
      status: 'no_rule',
      domain: new URL(url).hostname,
      message: `Rule ${ruleName} produced empty content`,
    };
  }

  const { body, usedImages } = renderBlocks(blocks, options?.imageMap);
  const clippedAt = req.capturedAt ?? new Date().toISOString();
  const markdown = options?.includeFrontmatter
    ? frontmatter({ ...meta, source: url, clippedAt }) + body
    : body;
  const wordCount = body.replace(/\s+/g, '').length;

  return {
    status: 'ok',
    markdown,
    doc: meta,
    usedImages,
    rule: ruleName,
    wordCount,
  };
}

export function clipDocument(
  req: CleanRequest,
  rules: readonly CleanRule[],
  options?: ClipDocumentOptions,
): CleanResult {
  try {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url);
    } catch {
      return { status: 'error', message: `Invalid URL: ${req.url}` };
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return { status: 'error', message: `Unsupported URL protocol: ${parsedUrl.protocol}` };
    }
    if (!req.html || !req.html.trim()) {
      return { status: 'error', message: 'HTML content is empty' };
    }

    const host = parsedUrl.hostname;
    const doc = parseDoc(req.html);
    const rule = selectRule(req.url, rules);

    if (!rule) {
      const gen = genericExtract(req.html, req.url);
      if (!gen) {
        return {
          status: 'no_rule',
          domain: host,
          message: `No matching rule for ${host} and Readability extraction failed`,
        };
      }
      const blocks = normalizeContent(gen.blocksSource);
      return finalizeResult(blocks, gen.meta, req.url, 'readability', req, options);
    }

    const content = selectContent(doc, rule);
    if (!content) {
      return {
        status: 'no_rule',
        domain: host,
        message: `Rule ${rule.match} selector did not match: ${rule.content}`,
      };
    }

    const meta = extractMetadata(doc, rule, req.url);
    cleanContent(content, rule, req.url);
    const blocks = normalizeContent(content);
    return finalizeResult(blocks, meta, req.url, rule.name ?? rule.match, req, options);
  } catch (error: unknown) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
