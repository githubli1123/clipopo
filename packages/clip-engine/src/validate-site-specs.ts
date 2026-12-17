import type { SiteSpecOverride } from '@clipopo/shared';
import { parseSiteSpecOverridesJson } from '@clipopo/site-specs';
import { parseHTML } from 'linkedom';

export function isValidCssSelector(selector: unknown): selector is string {
  if (typeof selector !== 'string' || !selector.trim()) {
    return false;
  }
  const { document } = parseHTML('<div></div>');
  try {
    document.querySelector(selector);
    return true;
  } catch {
    return false;
  }
}

export function parseSiteSpecOverridesWithDomCheck(rawJson: string): {
  readonly overrides: SiteSpecOverride[];
  readonly errors: string[];
} {
  return parseSiteSpecOverridesJson(rawJson, { isSelectorValid: isValidCssSelector });
}
