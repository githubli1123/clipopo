export function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  return a >= 224;
}

function isIpv4Literal(host: string): boolean {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return false;
  }
  return host.split('.').every((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function parseIpv4MappedSuffix(suffix: string): string | null {
  if (suffix.includes('.')) {
    return isIpv4Literal(suffix) ? suffix : null;
  }
  const segments = suffix.split(':');
  if (segments.length !== 2) {
    return null;
  }
  const hi = Number.parseInt(segments[0] ?? '', 16);
  const lo = Number.parseInt(segments[1] ?? '', 16);
  if (
    !Number.isInteger(hi) ||
    !Number.isInteger(lo) ||
    hi < 0 ||
    hi > 0xffff ||
    lo < 0 ||
    lo > 0xffff
  ) {
    return null;
  }
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateIpv6(host: string): boolean {
  const lower = host.toLowerCase();
  if (lower === '::' || lower === '::1') {
    return true;
  }
  if (lower.startsWith('::ffff:')) {
    const mapped = parseIpv4MappedSuffix(lower.slice('::ffff:'.length));
    return mapped ? isPrivateIpv4(mapped) : true;
  }
  const firstHextet = lower.split(':')[0] ?? '';
  if (firstHextet.length > 0) {
    const firstVal = Number.parseInt(firstHextet, 16);
    if (Number.isInteger(firstVal)) {
      // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast
      if ((firstVal & 0xfe00) === 0xfc00) return true;
      if ((firstVal & 0xffc0) === 0xfe80) return true;
      if ((firstVal & 0xff00) === 0xff00) return true;
    }
  }
  return false;
}

export function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, '');
  if (isIpv4Literal(clean)) {
    return isPrivateIpv4(clean);
  }
  if (clean.includes(':')) {
    return isPrivateIpv6(clean);
  }
  return true;
}

export function isSafeExternalUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  let host = parsed.hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  host = host.replace(/\.+$/, '');
  if (!host) {
    return false;
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false;
  }

  if (isIpv4Literal(host)) {
    return !isPrivateIpv4(host);
  }
  if (host.includes(':')) {
    return !isPrivateIpv6(host);
  }
  return true;
}

export function isAllowedCaptureNavigationUrl(rawUrl: string, isMainFrame: boolean): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (!isMainFrame && (parsed.protocol === 'about:' || parsed.protocol === 'blob:')) {
    return true;
  }

  return isSafeExternalUrl(rawUrl);
}

export function isAllowedClipSubresourceUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol === 'blob:' || parsed.protocol === 'data:' || parsed.protocol === 'about:') {
    return true;
  }
  if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
    const httpEquivalent = `${parsed.protocol === 'wss:' ? 'https:' : 'http:'}${rawUrl.slice(parsed.protocol.length)}`;
    return isSafeExternalUrl(httpEquivalent);
  }

  return isSafeExternalUrl(rawUrl);
}
