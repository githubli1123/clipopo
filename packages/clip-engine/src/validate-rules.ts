import { CleanRuleSchema } from '@clipopo/shared';
import { parseHTML } from 'linkedom';
import { parseMatch } from './router.js';
import type { CleanRule } from './types.js';

function selectorOk(sel: unknown): sel is string {
  if (typeof sel !== 'string' || !sel.trim()) {
    return false;
  }
  const { document } = parseHTML('<div></div>');
  try {
    document.querySelector(sel);
    return true;
  } catch {
    return false;
  }
}

export function validateRule(raw: unknown): string | null {
  const parsed = CleanRuleSchema.strict().safeParse(raw);
  if (!parsed.success) {
    return parsed.error.issues[0]?.message ?? 'Invalid clean rule schema';
  }

  const rule = parsed.data;
  if (!parseMatch(rule.match)) {
    return `Invalid match pattern: ${JSON.stringify(rule.match)}`;
  }
  if (!selectorOk(rule.content)) {
    return `Invalid content selector: ${JSON.stringify(rule.content)}`;
  }
  if (rule.remove && !rule.remove.every((s) => selectorOk(s))) {
    return 'remove contains an invalid CSS selector';
  }
  if (rule.keep && !rule.keep.every((s) => selectorOk(s))) {
    return 'keep contains an invalid CSS selector';
  }
  if (rule.meta) {
    for (const [k, v] of Object.entries(rule.meta)) {
      if (v !== undefined && !selectorOk(v)) {
        return `meta.${k} contains an invalid CSS selector`;
      }
    }
  }
  return null;
}

export function parseRulesJson(rawJson: string): {
  readonly rules: CleanRule[];
  readonly errors: string[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error: unknown) {
    return {
      rules: [],
      errors: [`JSON parse failed: ${error instanceof Error ? error.message : String(error)}`],
    };
  }

  const list = Array.isArray(parsed) ? parsed : [parsed];
  const rules: CleanRule[] = [];
  const errors: string[] = [];

  list.forEach((entry, index) => {
    const err = validateRule(entry);
    if (err) {
      errors.push(`[${index}]: ${err}`);
      return;
    }
    const rule = entry as CleanRule;
    if (rule.enabled !== false) {
      rules.push(rule);
    }
  });

  return { rules, errors };
}
