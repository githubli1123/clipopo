import { BUILTIN_RULES } from './builtin-rules.js';
import { applyRemove, parseDoc, selectContent } from './clean.js';
import { extractMetadata } from './metadata.js';
import { detectBlockedClipRequest } from './pipeline/blocked-guard.js';
import { clampNestingDepth } from './pipeline/depth-guard.js';
import { extractAndNormalizeMedia } from './pipeline/media-pass.js';
import { preprocessDocument, type PreprocessedHints } from './pipeline/preprocess.js';
import { frontmatter, rewriteImageUrls, rewriteMediaRefs } from './render-md.js';
import { ruleMatches, selectRule } from './router.js';
import { BUILTIN_SITE_ADAPTERS } from './adapters/builtin-adapters.js';
import { selectSiteAdapter } from './adapters/registry.js';
import { defaultStandardizer } from './standardizer/defuddle-adapter.js';
import type {
  CleanDiagnostics,
  CleanRequest,
  CleanResult,
  CleanRule,
  CleanStrategy,
  ClipDocMeta,
  ClipDocumentOptions,
  MediaAsset,
  SiteAdapter,
  StandardizerEngine,
} from './types.js';

const BUILTIN_MATCHES = new Set(BUILTIN_RULES.map((r) => r.match));

function hasDisabledRuleMatch(url: string, rules: readonly CleanRule[]): boolean {
  return rules.some((r) => r.enabled === false && ruleMatches(r, url));
}

function isOverrideRule(rule: CleanRule): boolean {
  const builtin = BUILTIN_RULES.find((b) => b.match === rule.match);
  if (!builtin) {
    return !BUILTIN_MATCHES.has(rule.match);
  }
  return JSON.stringify(builtin) !== JSON.stringify(rule);
}

function mergeMeta(
  primary: Partial<ClipDocMeta> | undefined,
  secondary: ClipDocMeta,
  hints?: CleanRequest['metaHints'],
  fallbackHost?: string,
): ClipDocMeta {
  return {
    title: primary?.title?.trim() || secondary.title || hints?.title?.trim() || fallbackHost || '',
    author: primary?.author?.trim() || secondary.author || hints?.author?.trim() || undefined,
    published:
      primary?.published?.trim() || secondary.published || hints?.published?.trim() || undefined,
  };
}

function hasUsableContent(root: Element, media: readonly MediaAsset[]): boolean {
  const textLen = (root.textContent ?? '').replace(/\s+/g, '').length;
  if (textLen > 0) {
    return true;
  }
  if (media.length > 0) {
    return true;
  }
  return Boolean(root.querySelector('pre, code, table, math'));
}

function stripDuplicateTitle(markdown: string, title: string): string {
  const normalizedTitle = title.trim();
  if (!normalizedTitle) return markdown;
  const lines = markdown.split('\n');
  const firstLine = (lines[0] ?? '').trim();
  if (firstLine === normalizedTitle || firstLine === `# ${normalizedTitle}`) {
    return lines.slice(1).join('\n').trimStart();
  }
  return markdown;
}

async function tryRuleOrAdapter(params: {
  readonly doc: Document;
  readonly req: CleanRequest;
  readonly rule: CleanRule | null;
  readonly adapter: SiteAdapter | null;
  readonly standardizer: StandardizerEngine;
  readonly host: string;
}): Promise<{
  readonly container: Element;
  readonly meta: ClipDocMeta;
  readonly ruleName: string;
  readonly strategy: CleanStrategy;
} | null> {
  const { doc, req, rule, adapter, standardizer, host } = params;
  const contentSelector = rule?.content ?? adapter?.contentSelector;
  if (!contentSelector) {
    return null;
  }

  adapter?.preprocess?.(doc, req);
  const selected = rule ? selectContent(doc, rule) : doc.querySelector(contentSelector);
  if (!selected) {
    return null;
  }

  const ruleMeta = extractMetadata(doc, rule, req.url);
  const adapterMeta = adapter?.extractMetadata?.(doc, req);
  const meta = mergeMeta(adapterMeta, ruleMeta, req.metaHints, host);

  const removeList = rule?.remove ?? adapter?.removeSelectors ?? [];
  const keepList = rule?.keep ?? adapter?.keepSelectors ?? [];
  applyRemove(selected, removeList, keepList);
  selected
    .querySelectorAll(
      'script, noscript, template, style, link, form, input, button, select, textarea',
    )
    .forEach((el) => el.remove());

  adapter?.postprocess?.(selected, req);

  const standardized = await standardizer.standardize(doc, {
    url: req.url,
    contentSelector,
    strictContentSelector: true,
  });

  if (!standardized) {
    return null;
  }

  const contentDoc = parseDoc(standardized.contentHtml);
  const container = contentDoc.body ?? contentDoc.documentElement;
  if (!container) {
    return null;
  }

  const strategy: CleanStrategy =
    rule && isOverrideRule(rule) ? 'override_rule' : adapter ? 'site_adapter' : 'builtin_rule';

  return {
    container,
    meta: mergeMeta(meta, standardized.meta, req.metaHints, host),
    ruleName: adapter ? adapter.name : (rule?.name ?? rule?.match ?? 'rule'),
    strategy,
  };
}

export async function clipDocument(
  req: CleanRequest,
  rules: readonly CleanRule[],
  options?: ClipDocumentOptions,
): Promise<CleanResult> {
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
    const standardizer = options?.standardizer ?? defaultStandardizer;
    const adapters = options?.adapters ?? BUILTIN_SITE_ADAPTERS;

    const matchedRule = selectRule(req.url, rules);
    const disabledByRule = !matchedRule && hasDisabledRuleMatch(req.url, rules);
    const matchedAdapter = disabledByRule ? null : selectSiteAdapter(req.url, adapters);

    let resolved: {
      readonly container: Element;
      readonly meta: ClipDocMeta;
      readonly ruleName: string;
      readonly strategy: CleanStrategy;
      readonly fallbackFrom?: string;
      readonly preHints: PreprocessedHints;
    } | null = null;

    let fallbackFrom: string | undefined;

    if (matchedRule || matchedAdapter) {
      const workDoc = parseDoc(req.html);
      const preHints = preprocessDocument(workDoc, req);
      const attempt = await tryRuleOrAdapter({
        doc: workDoc,
        req,
        rule: matchedRule,
        adapter: matchedAdapter,
        standardizer,
        host,
      });
      if (attempt) {
        resolved = { ...attempt, preHints };
      } else {
        const blockedReason = detectBlockedClipRequest(parsedUrl, workDoc, req, matchedAdapter);
        if (blockedReason) {
          return { status: 'error', message: blockedReason };
        }
        fallbackFrom = matchedRule ? (matchedRule.name ?? matchedRule.match) : matchedAdapter?.name;
      }
    }

    if (!resolved) {
      const genericDoc = parseDoc(req.html);
      const blockedReason = detectBlockedClipRequest(parsedUrl, genericDoc, req, matchedAdapter);
      if (blockedReason) {
        return { status: 'error', message: blockedReason };
      }
      const preHints = preprocessDocument(genericDoc, req);
      const generic = await standardizer.standardize(genericDoc, {
        url: req.url,
        strictContentSelector: false,
      });
      if (!generic) {
        return {
          status: 'no_rule',
          domain: host,
          message: `No matching rule for ${host} and generic extraction failed`,
        };
      }
      const contentDoc = parseDoc(generic.contentHtml);
      const container = contentDoc.body ?? contentDoc.documentElement;
      if (!container) {
        return {
          status: 'no_rule',
          domain: host,
          message: `Generic extraction produced no container for ${host}`,
        };
      }
      resolved = {
        container,
        meta: mergeMeta(undefined, generic.meta, req.metaHints, host),
        ruleName: generic.extractorType || 'defuddle',
        strategy: 'generic',
        fallbackFrom,
        preHints,
      };
    }

    clampNestingDepth(resolved.container, 4);
    const { media, usedImages } = extractAndNormalizeMedia(
      resolved.container,
      req.url,
      req,
      resolved.preHints,
    );

    if (!hasUsableContent(resolved.container, media)) {
      return {
        status: 'no_rule',
        domain: host,
        message: `Rule ${resolved.ruleName} produced empty content`,
      };
    }

    let body = await standardizer.toMarkdown(resolved.container.innerHTML, req.url);
    body = stripDuplicateTitle(body, resolved.meta.title);

    if (!body.trim() && media.length === 0) {
      return {
        status: 'no_rule',
        domain: host,
        message: `Rule ${resolved.ruleName} produced empty markdown`,
      };
    }

    if (options?.imageMap) {
      body = rewriteImageUrls(body, options.imageMap);
    }
    if (options?.mediaMap) {
      body = rewriteMediaRefs(body, options.mediaMap);
    }

    const clippedAt = req.capturedAt ?? new Date().toISOString();
    const markdown = options?.includeFrontmatter
      ? frontmatter({ ...resolved.meta, source: req.url, clippedAt }) + body
      : body;
    const wordCount = body.replace(/\s+/g, '').length;
    const diagnostics: CleanDiagnostics = resolved.fallbackFrom
      ? { strategy: resolved.strategy, fallbackFrom: resolved.fallbackFrom }
      : { strategy: resolved.strategy };

    return {
      status: 'ok',
      markdown,
      doc: resolved.meta,
      usedImages,
      media,
      rule: resolved.ruleName,
      wordCount,
      diagnostics,
    };
  } catch (error: unknown) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
