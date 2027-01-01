import { rewriteImageUrls } from '@clipopo/shared';
import {
  BUILTIN_SITE_SPECS,
  matchSiteSpecForCapture,
  matchSiteSpecForClean,
} from '@clipopo/site-specs';
import {
  BUILTIN_SITE_ADAPTERS,
  removeOpenAiRelatedPosts,
  unwrapDiscourseLightboxes,
} from './adapters/builtin-adapters.js';
import { findSiteAdapterById } from './adapters/registry.js';
import { applyRemove, parseDoc, selectContent } from './clean.js';
import { extractMetadata } from './metadata.js';
import { detectBlockedClipRequest } from './pipeline/blocked-guard.js';
import { clampNestingDepth } from './pipeline/depth-guard.js';
import { extractAndNormalizeMedia } from './pipeline/media-pass.js';
import { protectMediaSlots, reconcileMediaSlots, type MediaSlots } from './pipeline/media-slots.js';
import { preprocessDocument } from './pipeline/preprocess.js';
import { frontmatter } from './render-md.js';
import { defaultStandardizer } from './standardizer/defuddle-adapter.js';
import type {
  CleanDiagnostics,
  CleanRequest,
  CleanResult,
  CleanStrategy,
  ClipDocMeta,
  ClipDocumentOptions,
  MediaAsset,
  SiteAdapter,
  SiteSpec,
  StandardizerEngine,
} from './types.js';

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

function cleanDiagnostics(
  strategy: CleanStrategy,
  fallbackFrom: string | undefined,
  slots: MediaSlots,
  retained?: ReadonlySet<string>,
): CleanDiagnostics {
  const mediaReconciliation = reconcileMediaSlots(slots, retained);
  return {
    strategy,
    ...(fallbackFrom ? { fallbackFrom } : {}),
    ...(mediaReconciliation ? { mediaReconciliation } : {}),
  };
}

async function trySiteSpec(params: {
  readonly doc: Document;
  readonly req: CleanRequest;
  readonly spec: SiteSpec;
  readonly adapter: SiteAdapter | null;
  readonly standardizer: StandardizerEngine;
  readonly host: string;
}): Promise<{
  readonly container: Element;
  readonly meta: ClipDocMeta;
  readonly ruleName: string;
  readonly strategy: CleanStrategy;
  readonly slots: MediaSlots;
} | null> {
  const { doc, req, spec, adapter, standardizer, host } = params;
  const clean = spec.clean;
  if (!clean) {
    return null;
  }

  adapter?.preprocess?.(doc, req);
  const selected = selectContent(doc, clean.contentSelector);
  if (!selected) {
    return null;
  }

  const specMeta = extractMetadata(doc, clean.metaSelectors, req.url);
  const adapterMeta = adapter?.extractMetadata?.(doc, req);
  const meta = mergeMeta(adapterMeta, specMeta, req.metaHints, host);

  applyRemove(selected, clean.removeSelectors ?? [], clean.keepSelectors ?? []);
  selected
    .querySelectorAll(
      'script, noscript, template, style, link, form, input, button, select, textarea',
    )
    .forEach((el) => el.remove());

  adapter?.postprocess?.(selected, req);

  const slots = protectMediaSlots(selected, req);
  const standardized = await standardizer.standardize(doc, {
    url: req.url,
    contentSelector: clean.contentSelector,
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

  return {
    container,
    meta: mergeMeta(meta, standardized.meta, req.metaHints, host),
    ruleName: spec.id,
    slots,
    strategy: adapter ? 'site_adapter' : 'site_spec',
  };
}

export async function clipDocument(
  req: CleanRequest,
  siteSpecs: readonly SiteSpec[] = BUILTIN_SITE_SPECS,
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

    const cleanSpec = matchSiteSpecForClean(req.url, siteSpecs);
    const captureSpec = matchSiteSpecForCapture(req.url, siteSpecs);
    const matchedAdapter = cleanSpec?.clean
      ? findSiteAdapterById(cleanSpec.clean.adapterId ?? cleanSpec.id, adapters)
      : null;

    let resolved: {
      readonly container: Element;
      readonly meta: ClipDocMeta;
      readonly ruleName: string;
      readonly strategy: CleanStrategy;
      readonly fallbackFrom?: string;
      readonly slots: MediaSlots;
    } | null = null;

    let fallbackFrom: string | undefined;

    if (cleanSpec) {
      const workDoc = parseDoc(req.html);
      preprocessDocument(workDoc, req);
      const attempt = await trySiteSpec({
        doc: workDoc,
        req,
        spec: cleanSpec,
        adapter: matchedAdapter,
        standardizer,
        host,
      });
      if (attempt) {
        resolved = attempt;
      } else {
        const blockedReason = detectBlockedClipRequest(parsedUrl, workDoc, req, captureSpec);
        if (blockedReason) {
          return { status: 'error', message: blockedReason };
        }
        fallbackFrom = cleanSpec.id;
      }
    }

    if (!resolved) {
      const genericDoc = parseDoc(req.html);
      const blockedReason = detectBlockedClipRequest(parsedUrl, genericDoc, req, captureSpec);
      if (blockedReason) {
        return { status: 'error', message: blockedReason };
      }
      preprocessDocument(genericDoc, req);
      unwrapDiscourseLightboxes(genericDoc, req.url);
      removeOpenAiRelatedPosts(genericDoc, parsedUrl);
      if (captureSpec.id === 'v2ex' && /^\/t\/\d+\/?$/.test(parsedUrl.pathname)) {
        genericDoc.querySelector('#Rightbar #pro-campaign-container')?.remove();
      }
      const slots = protectMediaSlots(genericDoc.body ?? genericDoc.documentElement, req);
      const generic = await standardizer.standardize(genericDoc, {
        url: req.url,
        strictContentSelector: false,
      });
      const contentDoc = generic && parseDoc(generic.contentHtml);
      const container = contentDoc?.body ?? contentDoc?.documentElement;
      if (!generic || !container) {
        return {
          status: 'no_rule',
          domain: host,
          message: generic
            ? `Generic extraction produced no container for ${host}`
            : `No matching site spec for ${host} and generic extraction failed`,
          diagnostics: cleanDiagnostics('generic', fallbackFrom, slots),
        };
      }
      resolved = {
        container,
        meta: mergeMeta(undefined, generic.meta, req.metaHints, host),
        ruleName: generic.extractorType || 'defuddle',
        strategy: 'generic',
        fallbackFrom,
        slots,
      };
    }

    clampNestingDepth(resolved.container, 4);
    const { media, retained } = extractAndNormalizeMedia(
      resolved.container,
      req.url,
      resolved.slots,
    );
    const diagnostics = cleanDiagnostics(
      resolved.strategy,
      resolved.fallbackFrom,
      resolved.slots,
      retained,
    );

    if (!hasUsableContent(resolved.container, media)) {
      return {
        status: 'no_rule',
        domain: host,
        diagnostics,
        message: `Rule ${resolved.ruleName} produced empty content`,
      };
    }

    let body = await standardizer.toMarkdown(resolved.container.innerHTML, req.url);
    body = stripDuplicateTitle(body, resolved.meta.title);

    if (!body.trim() && media.length === 0) {
      return {
        status: 'no_rule',
        domain: host,
        diagnostics,
        message: `Rule ${resolved.ruleName} produced empty markdown`,
      };
    }

    if (options?.imageMap) {
      body = rewriteImageUrls(body, options.imageMap);
    }

    const clippedAt = req.capturedAt ?? new Date().toISOString();
    const markdown = options?.includeFrontmatter
      ? frontmatter({ ...resolved.meta, source: req.url, clippedAt }) + body
      : body;
    const wordCount = body.replace(/\s+/g, '').length;
    return {
      status: 'ok',
      markdown,
      doc: resolved.meta,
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
