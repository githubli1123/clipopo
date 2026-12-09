import type { CleanRule } from './types.js';

export interface ParsedMatch {
  readonly host: string;
  readonly path: string | null;
}

/** Parse a rule match pattern into normalized host and optional path prefix. */
export function parseMatch(match: string): ParsedMatch | null {
  if (typeof match !== 'string') {
    return null;
  }
  let s = match.trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '');
  s = s.replace(/\/+$/, '');
  if (!s) {
    return null;
  }

  const slash = s.indexOf('/');
  let host = slash === -1 ? s : s.slice(0, slash);
  const path = slash === -1 ? null : s.slice(slash + 1).replace(/^\/+/, '') || null;

  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end !== -1) {
      host = host.slice(1, end);
    }
  } else {
    const colon = host.indexOf(':');
    if (colon !== -1) {
      host = host.slice(0, colon);
    }
  }

  if (!host || !/^[a-z0-9*.-]+(\.[a-z0-9*-]+)+$|^localhost$/.test(host)) {
    return null;
  }
  return { host, path };
}

function hostMatches(hostPattern: string, host: string): boolean {
  if (hostPattern.startsWith('*.')) {
    const base = hostPattern.slice(2);
    return host === base || host.endsWith(`.${base}`);
  }
  return host === hostPattern;
}

export function ruleMatches(rule: CleanRule, url: string): boolean {
  const pm = parseMatch(rule.match);
  if (!pm) {
    return false;
  }
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (!hostMatches(pm.host, u.hostname.toLowerCase())) {
    return false;
  }
  if (pm.path === null) {
    return true;
  }
  const path = u.pathname.replace(/^\//, '');
  const esc = pm.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${esc}$`).test(path);
}

function scoreRule(rule: CleanRule): number {
  const pm = parseMatch(rule.match);
  return (pm?.path ? 10000 : 0) + (pm?.path?.length ?? 0);
}

/** Pick the most specific matching rule (path-level > domain-level, longer path pattern wins). */
export function selectRule(url: string, rules: readonly CleanRule[]): CleanRule | null {
  const hits = rules
    .filter((r) => r.enabled !== false && ruleMatches(r, url))
    .sort((a, b) => scoreRule(b) - scoreRule(a));
  return hits[0] ?? null;
}
