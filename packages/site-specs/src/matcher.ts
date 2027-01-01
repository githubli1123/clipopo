import type { SiteSpec } from '@clipopo/shared';
import { BUILTIN_SITE_SPECS } from './builtin-specs.js';
import { DEFAULT_LOGIN_PATH_PREFIXES } from './defaults.js';

export interface ParsedUrlPattern {
  readonly host: string;
  readonly path: string | null;
}

const VALID_HOST_PATTERN_RE = /^[a-z0-9*.-]+(\.[a-z0-9*-]+)+$|^localhost$/;

export function parseUrlPattern(pattern: string): ParsedUrlPattern | null {
  if (typeof pattern !== 'string') {
    return null;
  }
  const trimmed = pattern.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  if (trimmed === '*') {
    return { host: '*', path: null };
  }

  let normalized = trimmed.replace(/^https?:\/\//, '');
  normalized = normalized.replace(/\/+$/, '');
  if (!normalized) {
    return null;
  }

  const slash = normalized.indexOf('/');
  let host = slash === -1 ? normalized : normalized.slice(0, slash);
  const path = slash === -1 ? null : normalized.slice(slash + 1).replace(/^\/+/, '') || null;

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

  if (!host || !VALID_HOST_PATTERN_RE.test(host)) {
    return null;
  }
  return { host, path };
}

export function hostMatchesPattern(hostname: string, pattern: string): boolean {
  const normalizedHost = hostname.trim().toLowerCase();
  const normalizedPattern = pattern.trim().toLowerCase();
  if (!normalizedHost || !normalizedPattern) {
    return false;
  }
  if (normalizedPattern === '*') {
    return true;
  }
  if (normalizedPattern.startsWith('*.')) {
    const base = normalizedPattern.slice(2);
    return normalizedHost === base || normalizedHost.endsWith(`.${base}`);
  }
  return normalizedHost === normalizedPattern;
}

export function urlMatchesPattern(pattern: string, rawUrl: string): boolean {
  const parsedPattern = parseUrlPattern(pattern);
  if (!parsedPattern) {
    return false;
  }
  const parsedUrl = parseUrlHostAndPath(rawUrl);
  if (!parsedUrl) {
    return false;
  }
  if (!hostMatchesPattern(parsedUrl.hostname, parsedPattern.host)) {
    return false;
  }
  if (parsedPattern.path === null) {
    return true;
  }
  // Normalize both sides like parseUrlPattern so /explore/ cannot stand in for a note ID.
  const path = parsedUrl.pathname.replace(/^\//, '').replace(/\/+$/, '');
  const escaped = parsedPattern.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(path);
}

function parseUrlHostAndPath(
  rawUrl: string,
): { readonly hostname: string; readonly pathname: string } | null {
  const trimmed = rawUrl.trim();
  const schemeMatch = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)([^?#]*)/i.exec(trimmed);
  if (!schemeMatch?.[1]) {
    return null;
  }
  let authority = schemeMatch[1];
  const atIndex = authority.lastIndexOf('@');
  if (atIndex !== -1) {
    authority = authority.slice(atIndex + 1);
  }
  let hostname = authority;
  if (hostname.startsWith('[')) {
    const end = hostname.indexOf(']');
    if (end === -1) {
      return null;
    }
    hostname = hostname.slice(1, end);
  } else {
    const colon = hostname.indexOf(':');
    if (colon !== -1) {
      hostname = hostname.slice(0, colon);
    }
  }
  if (!hostname) {
    return null;
  }
  return {
    hostname: hostname.toLowerCase(),
    pathname: schemeMatch[2] || '/',
  };
}

function hostPatternScore(pattern: string): number {
  const normalized = pattern.trim().toLowerCase();
  if (normalized === '*') {
    return 0;
  }
  return normalized.startsWith('*.') ? 100 + normalized.length : 1000 + normalized.length;
}

function cleanPatternScore(pattern: string): number {
  const parsed = parseUrlPattern(pattern);
  if (!parsed) {
    return -1;
  }
  const pathScore = parsed.path ? 10_000 + parsed.path.length : 0;
  return pathScore + hostPatternScore(parsed.host);
}

export function matchSiteSpecForCapture(
  rawUrl: string,
  specs: readonly SiteSpec[] = BUILTIN_SITE_SPECS,
): SiteSpec {
  const genericFallback =
    specs.find((spec) => spec.id === 'generic' && spec.enabled !== false) ??
    BUILTIN_SITE_SPECS.find((spec) => spec.id === 'generic')!;

  const parsedUrl = parseUrlHostAndPath(rawUrl);
  if (!parsedUrl) {
    return genericFallback;
  }
  const { hostname } = parsedUrl;

  let bestSpec: SiteSpec | null = null;
  let bestScore = -1;

  for (const spec of specs) {
    if (spec.enabled === false || spec.id === 'generic') {
      continue;
    }
    if (!spec.capture && !spec.gates) {
      continue;
    }
    for (const pattern of spec.hostPatterns) {
      if (!hostMatchesPattern(hostname, pattern)) {
        continue;
      }
      const score = hostPatternScore(pattern) + (spec.capture ? 10 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestSpec = spec;
      }
    }
  }

  return bestSpec ?? genericFallback;
}

export function matchSiteSpecForClean(
  rawUrl: string,
  specs: readonly SiteSpec[] = BUILTIN_SITE_SPECS,
): SiteSpec | null {
  let bestSpec: SiteSpec | null = null;
  let bestScore = -1;

  for (const spec of specs) {
    if (spec.enabled === false || !spec.clean) {
      continue;
    }
    const patterns =
      spec.urlPatterns && spec.urlPatterns.length > 0 ? spec.urlPatterns : spec.hostPatterns;
    for (const pattern of patterns) {
      if (!urlMatchesPattern(pattern, rawUrl)) {
        continue;
      }
      const score = cleanPatternScore(pattern);
      if (score > bestScore) {
        bestScore = score;
        bestSpec = spec;
      }
    }
  }

  return bestSpec;
}

export function isLoginLandingPath(
  pathname: string,
  extraPrefixes: readonly string[] = [],
): boolean {
  const normalized = pathname.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  const prefixes = [...DEFAULT_LOGIN_PATH_PREFIXES, ...extraPrefixes];
  return prefixes.some((prefix) => {
    const p = prefix.trim().toLowerCase();
    if (!p) {
      return false;
    }
    return normalized === p || normalized.startsWith(p.endsWith('/') ? p : `${p}/`);
  });
}
