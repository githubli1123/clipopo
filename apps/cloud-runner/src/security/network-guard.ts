import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  isAllowedCaptureNavigationUrl,
  isAllowedClipSubresourceUrl,
  isPrivateIpAddress,
  isSafeExternalUrl,
} from '@clipopo/capture-engine';
import { throwAppError } from '@clipopo/shared';

export type DnsLookupAll = (hostname: string) => Promise<readonly { readonly address: string }[]>;

export interface NetworkGuardOptions {
  readonly dnsLookup?: DnsLookupAll;
  readonly dnsCacheTtlMs?: number;
  readonly nowMs?: () => number;
  /**
   * Programmatic test-only flag allowing 127.0.0.1 / [::1] fixtures in local integration tests.
   * Never wired to env.ts.
   */
  readonly allowLoopbackForTest?: boolean;
}

export interface RunnerNetworkGuard {
  isSafeUrl(rawUrl: string): Promise<boolean>;
  isAllowedSubresource(rawUrl: string): Promise<boolean>;
  isAllowedNavigation(rawUrl: string, isMainFrame: boolean): Promise<boolean>;
  assertSafeTargetUrl(rawUrl: string): Promise<void>;
}

const DEFAULT_DNS_CACHE_TTL_MS = 60_000;

function extractCleanHostname(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    let host = parsed.hostname.toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) {
      host = host.slice(1, -1);
    }
    host = host.replace(/\.+$/, '');
    return host || null;
  } catch {
    return null;
  }
}

function isLoopbackLiteral(host: string): boolean {
  return host === '127.0.0.1' || host === '::1';
}

function isSingleLabelNonIp(host: string): boolean {
  return isIP(host) === 0 && !host.includes('.');
}

export function createRunnerNetworkGuard(options?: NetworkGuardOptions): RunnerNetworkGuard {
  const dnsLookup: DnsLookupAll =
    options?.dnsLookup ?? ((host) => lookup(host, { all: true, verbatim: true }));
  const cacheTtlMs = options?.dnsCacheTtlMs ?? DEFAULT_DNS_CACHE_TTL_MS;
  const nowMs = options?.nowMs ?? (() => Date.now());
  const allowLoopback = options?.allowLoopbackForTest === true;
  const dnsCache = new Map<string, { readonly allowed: boolean; readonly expiresAtMs: number }>();

  const checkResolvedHost = async (host: string): Promise<boolean> => {
    if (allowLoopback && isLoopbackLiteral(host)) {
      return true;
    }
    if (isSingleLabelNonIp(host)) {
      return false;
    }
    const ipVer = isIP(host);
    if (ipVer !== 0) {
      return !isPrivateIpAddress(host);
    }

    const now = nowMs();
    const cached = dnsCache.get(host);
    if (cached && cached.expiresAtMs > now) {
      return cached.allowed;
    }

    try {
      const records = await dnsLookup(host);
      if (records.length === 0) {
        dnsCache.set(host, { allowed: false, expiresAtMs: now + 10_000 });
        return false;
      }
      const allowed = records.every((rec) => !isPrivateIpAddress(rec.address));
      dnsCache.set(host, { allowed, expiresAtMs: now + cacheTtlMs });
      return allowed;
    } catch {
      return false;
    }
  };

  const isSafeUrl = async (rawUrl: string): Promise<boolean> => {
    const host = extractCleanHostname(rawUrl);
    if (!host) {
      return false;
    }
    if (allowLoopback && isLoopbackLiteral(host)) {
      return true;
    }
    if (!isSafeExternalUrl(rawUrl)) {
      return false;
    }
    return checkResolvedHost(host);
  };

  const isAllowedSubresource = async (rawUrl: string): Promise<boolean> => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return false;
    }
    if (
      parsed.protocol === 'blob:' ||
      parsed.protocol === 'data:' ||
      parsed.protocol === 'about:'
    ) {
      return true;
    }
    if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
      const httpEquiv = `${parsed.protocol === 'wss:' ? 'https:' : 'http:'}${rawUrl.slice(parsed.protocol.length)}`;
      return isSafeUrl(httpEquiv);
    }
    if (allowLoopback) {
      const host = extractCleanHostname(rawUrl);
      if (host && isLoopbackLiteral(host)) {
        return true;
      }
    }
    if (!isAllowedClipSubresourceUrl(rawUrl)) {
      return false;
    }
    return isSafeUrl(rawUrl);
  };

  const isAllowedNavigation = async (rawUrl: string, isMainFrame: boolean): Promise<boolean> => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return false;
    }
    if (!isMainFrame && (parsed.protocol === 'about:' || parsed.protocol === 'blob:')) {
      return true;
    }
    if (allowLoopback) {
      const host = extractCleanHostname(rawUrl);
      if (host && isLoopbackLiteral(host)) {
        return true;
      }
    }
    if (!isAllowedCaptureNavigationUrl(rawUrl, isMainFrame)) {
      return false;
    }
    return isSafeUrl(rawUrl);
  };

  const assertSafeTargetUrl = async (rawUrl: string): Promise<void> => {
    const safe = await isSafeUrl(rawUrl);
    if (!safe) {
      throwAppError('INVALID_INPUT', 'Blocked unsafe or private network clip URL', {
        retryable: false,
      });
    }
  };

  return {
    isSafeUrl,
    isAllowedSubresource,
    isAllowedNavigation,
    assertSafeTargetUrl,
  };
}
