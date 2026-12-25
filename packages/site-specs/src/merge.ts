import {
  SiteSpecOverrideSchema,
  SiteSpecSchema,
  type RuleMetaSelectors,
  type SiteCaptureConfig,
  type SiteCleanConfig,
  type SiteGateConfig,
  type SiteSpec,
  type SiteSpecArrayMergeMode,
  type SiteSpecOverride,
} from '@clipopo/shared';
import { cloneSiteSpec } from './builtin-specs.js';
import { parseUrlPattern } from './matcher.js';

export interface SiteSpecValidationOptions {
  readonly isSelectorValid?: (selector: string) => boolean;
}

function mergeArray(
  base: readonly string[] | undefined,
  patch: readonly string[] | undefined,
  mode: SiteSpecArrayMergeMode,
): string[] | undefined {
  if (patch === undefined) {
    return base ? [...base] : undefined;
  }
  if (mode === 'replace') {
    return [...new Set(patch)];
  }
  return [...new Set([...(base ?? []), ...patch])];
}

function mergeMetaSelectors(
  base: RuleMetaSelectors | undefined,
  patch: RuleMetaSelectors | undefined,
): RuleMetaSelectors | undefined {
  if (!base && !patch) {
    return undefined;
  }
  return {
    ...(base?.title ? { title: base.title } : {}),
    ...(base?.author ? { author: base.author } : {}),
    ...(base?.published ? { published: base.published } : {}),
    ...(patch?.title !== undefined ? { title: patch.title } : {}),
    ...(patch?.author !== undefined ? { author: patch.author } : {}),
    ...(patch?.published !== undefined ? { published: patch.published } : {}),
  };
}

function mergeCaptureConfig(
  base: SiteCaptureConfig | undefined,
  patch: SiteSpecOverride['capture'],
  mode: SiteSpecArrayMergeMode,
): SiteCaptureConfig | undefined {
  if (!base && !patch) {
    return undefined;
  }
  const readySelectors = mergeArray(base?.readySelectors, patch?.readySelectors, mode) ?? [];
  const transientPathPrefixes = mergeArray(
    base?.transientPathPrefixes,
    patch?.transientPathPrefixes,
    mode,
  );
  return {
    readySelectors,
    scrollPreset: patch?.scrollPreset ?? base?.scrollPreset ?? 'default',
    ...(patch?.minReadyTextLength !== undefined
      ? { minReadyTextLength: patch.minReadyTextLength }
      : base?.minReadyTextLength !== undefined
        ? { minReadyTextLength: base.minReadyTextLength }
        : {}),
    ...(transientPathPrefixes ? { transientPathPrefixes } : {}),
    ...(patch?.transientGraceMs !== undefined
      ? { transientGraceMs: patch.transientGraceMs }
      : base?.transientGraceMs !== undefined
        ? { transientGraceMs: base.transientGraceMs }
        : {}),
    ...(patch?.stateExtractorId !== undefined
      ? { stateExtractorId: patch.stateExtractorId }
      : base?.stateExtractorId !== undefined
        ? { stateExtractorId: base.stateExtractorId }
        : {}),
    ...(patch?.uaMode !== undefined
      ? { uaMode: patch.uaMode }
      : base?.uaMode !== undefined
        ? { uaMode: base.uaMode }
        : {}),
  };
}

function mergeGateConfig(
  base: SiteGateConfig | undefined,
  patch: SiteSpecOverride['gates'],
  mode: SiteSpecArrayMergeMode,
): SiteGateConfig | undefined {
  if (!base && !patch) {
    return undefined;
  }
  const softModalCloseSelectors = mergeArray(
    base?.softModalCloseSelectors,
    patch?.softModalCloseSelectors,
    mode,
  );
  const softModalContainerSelectors = mergeArray(
    base?.softModalContainerSelectors,
    patch?.softModalContainerSelectors,
    mode,
  );
  const hardLoginPathPrefixes = mergeArray(
    base?.hardLoginPathPrefixes,
    patch?.hardLoginPathPrefixes,
    mode,
  );
  const hardLoginSelectors = mergeArray(base?.hardLoginSelectors, patch?.hardLoginSelectors, mode);
  const hardLoginTexts = mergeArray(base?.hardLoginTexts, patch?.hardLoginTexts, mode);
  const challengeTitlePatterns = mergeArray(
    base?.challengeTitlePatterns,
    patch?.challengeTitlePatterns,
    mode,
  );
  const challengeHtmlPatterns = mergeArray(
    base?.challengeHtmlPatterns,
    patch?.challengeHtmlPatterns,
    mode,
  );

  return {
    ...(softModalCloseSelectors ? { softModalCloseSelectors } : {}),
    ...(softModalContainerSelectors ? { softModalContainerSelectors } : {}),
    ...(hardLoginPathPrefixes ? { hardLoginPathPrefixes } : {}),
    ...(hardLoginSelectors ? { hardLoginSelectors } : {}),
    ...(hardLoginTexts ? { hardLoginTexts } : {}),
    ...(challengeTitlePatterns ? { challengeTitlePatterns } : {}),
    ...(challengeHtmlPatterns ? { challengeHtmlPatterns } : {}),
  };
}

function mergeCleanConfig(
  base: SiteCleanConfig | undefined,
  patch: SiteSpecOverride['clean'],
  mode: SiteSpecArrayMergeMode,
): SiteCleanConfig | undefined {
  if (!base && !patch) {
    return undefined;
  }
  const contentSelector = patch?.contentSelector ?? base?.contentSelector;
  if (!contentSelector) {
    return undefined;
  }
  const removeSelectors = mergeArray(base?.removeSelectors, patch?.removeSelectors, mode);
  const keepSelectors = mergeArray(base?.keepSelectors, patch?.keepSelectors, mode);
  const metaSelectors = mergeMetaSelectors(base?.metaSelectors, patch?.metaSelectors);
  const adapterId = patch?.adapterId ?? base?.adapterId;

  return {
    contentSelector,
    ...(removeSelectors ? { removeSelectors } : {}),
    ...(keepSelectors ? { keepSelectors } : {}),
    ...(metaSelectors ? { metaSelectors } : {}),
    ...(adapterId ? { adapterId } : {}),
  };
}

export function mergeSiteSpec(base: SiteSpec, override: SiteSpecOverride): SiteSpec {
  const mode: SiteSpecArrayMergeMode = override.arrayMergeMode ?? 'append';
  const hostPatterns = mergeArray(base.hostPatterns, override.hostPatterns, mode) ?? [
    ...base.hostPatterns,
  ];
  const urlPatterns = mergeArray(base.urlPatterns, override.urlPatterns, mode);
  const capture = mergeCaptureConfig(base.capture, override.capture, mode);
  const gates = mergeGateConfig(base.gates, override.gates, mode);
  const clean = mergeCleanConfig(base.clean, override.clean, mode);
  const comment = override._comment ?? base._comment;

  return {
    id: base.id,
    label: override.label ?? base.label,
    enabled: override.enabled ?? base.enabled,
    hostPatterns,
    ...(urlPatterns ? { urlPatterns } : {}),
    ...(capture ? { capture } : {}),
    ...(gates ? { gates } : {}),
    ...(clean ? { clean } : {}),
    ...(comment !== undefined ? { _comment: comment } : {}),
  };
}

export function mergeSiteSpecs(
  baseSpecs: readonly SiteSpec[],
  overrides: readonly SiteSpecOverride[],
): SiteSpec[] {
  const byId = new Map<string, SiteSpec>();
  for (const spec of baseSpecs) {
    byId.set(spec.id, cloneSiteSpec(spec));
  }

  for (const override of overrides) {
    const existing = byId.get(override.id);
    if (existing) {
      byId.set(override.id, mergeSiteSpec(existing, override));
      continue;
    }

    const { arrayMergeMode: _ignoredMode, ...candidate } = override;
    void _ignoredMode;
    const parsedNew = SiteSpecSchema.safeParse(candidate);
    if (parsedNew.success) {
      byId.set(parsedNew.data.id, parsedNew.data);
    }
  }

  return [...byId.values()];
}

function validateSelectors(
  override: SiteSpecOverride,
  isSelectorValid: (selector: string) => boolean,
): string | null {
  const selectorLists: Array<readonly [string, readonly string[] | undefined]> = [
    ['capture.readySelectors', override.capture?.readySelectors],
    ['gates.softModalCloseSelectors', override.gates?.softModalCloseSelectors],
    ['gates.softModalContainerSelectors', override.gates?.softModalContainerSelectors],
    ['gates.hardLoginSelectors', override.gates?.hardLoginSelectors],
    ['clean.removeSelectors', override.clean?.removeSelectors],
    ['clean.keepSelectors', override.clean?.keepSelectors],
  ];

  for (const [field, selectors] of selectorLists) {
    if (selectors && !selectors.every((s) => isSelectorValid(s))) {
      return `${field} contains an invalid CSS selector`;
    }
  }

  if (
    override.clean?.contentSelector !== undefined &&
    !isSelectorValid(override.clean.contentSelector)
  ) {
    return `clean.contentSelector contains an invalid CSS selector`;
  }

  if (override.clean?.metaSelectors) {
    for (const [key, sel] of Object.entries(override.clean.metaSelectors)) {
      if (sel !== undefined && !isSelectorValid(sel)) {
        return `clean.metaSelectors.${key} contains an invalid CSS selector`;
      }
    }
  }

  return null;
}

export function validateSiteSpecOverride(
  raw: unknown,
  options?: SiteSpecValidationOptions,
): { readonly override: SiteSpecOverride | null; readonly error: string | null } {
  const parsed = SiteSpecOverrideSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      override: null,
      error: parsed.error.issues[0]?.message ?? 'Invalid site spec override schema',
    };
  }

  const override = parsed.data;
  if (override.hostPatterns) {
    for (const pattern of override.hostPatterns) {
      if (!parseUrlPattern(pattern)) {
        return {
          override: null,
          error: `Invalid host pattern: ${JSON.stringify(pattern)}`,
        };
      }
    }
  }
  if (override.urlPatterns) {
    for (const pattern of override.urlPatterns) {
      if (!parseUrlPattern(pattern)) {
        return {
          override: null,
          error: `Invalid url pattern: ${JSON.stringify(pattern)}`,
        };
      }
    }
  }

  if (options?.isSelectorValid) {
    const selectorErr = validateSelectors(override, options.isSelectorValid);
    if (selectorErr) {
      return { override: null, error: selectorErr };
    }
  }

  return { override, error: null };
}

export function parseSiteSpecOverridesJson(
  rawJson: string,
  options?: SiteSpecValidationOptions,
): { readonly overrides: SiteSpecOverride[]; readonly errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error: unknown) {
    return {
      overrides: [],
      errors: [`JSON parse failed: ${error instanceof Error ? error.message : String(error)}`],
    };
  }

  const list = Array.isArray(parsed) ? parsed : [parsed];
  const overrides: SiteSpecOverride[] = [];
  const errors: string[] = [];

  list.forEach((entry, index) => {
    const { override, error } = validateSiteSpecOverride(entry, options);
    if (error || !override) {
      errors.push(`[${index}]: ${error ?? 'Invalid override'}`);
      return;
    }
    overrides.push(override);
  });

  return { overrides, errors };
}
