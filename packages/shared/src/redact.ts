const HARD_REDACTED_KEYS = new Set([
  'password',
  'passwd',
  'secret',
  'privatekey',
  'passphrase',
  'content',
  'rawbody',
]);

const TRACEABLE_REDACTED_KEYS = new Set([
  'token',
  'authorization',
  'apikey',
  'cookie',
  'credential',
  'accesstoken',
  'refreshtoken',
  'sessionid',
]);

const STACK_KEYS = new Set(['stack', 'componentstack']);

const MAX_DEPTH = 8;

function normalizeKey(key: string): string {
  return key.replace(/[_-]/g, '').toLowerCase();
}

function truncateString(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength)}...[truncated,len=${String(value.length)}]`;
}

function redactTraceableValue(value: unknown): string {
  const raw = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  const stripped = raw.replace(/^(bearer|basic)\s+/i, '').trim();
  const len = stripped.length;
  if (len >= 16) {
    return `[REDACTED:len=${String(len)},tail=${stripped.slice(-4)}]`;
  }
  return `[REDACTED:len=${String(len)}]`;
}

function sanitizeValue(
  input: unknown,
  maxStringLength: number,
  maxStackLength: number,
  seen: WeakSet<object>,
  depth: number,
): unknown {
  if (input === null || input === undefined) {
    return input;
  }
  if (typeof input === 'string') {
    return truncateString(input, maxStringLength);
  }
  if (typeof input === 'number' || typeof input === 'boolean') {
    return input;
  }
  if (typeof input === 'bigint') {
    return input.toString();
  }
  if (typeof input === 'symbol') {
    return input.toString();
  }
  if (typeof input !== 'object') {
    return '[Function]';
  }
  if (depth >= MAX_DEPTH) {
    return '[MaxDepth]';
  }
  if (seen.has(input)) {
    return '[Circular]';
  }
  seen.add(input);

  if (input instanceof Error) {
    const base: Record<string, unknown> = {
      name: input.name,
      message: truncateString(input.message, maxStringLength),
    };
    if (input.stack) {
      base['stack'] = truncateString(input.stack, maxStackLength);
    }
    if ('cause' in input && input.cause !== undefined) {
      base['cause'] = sanitizeValue(input.cause, maxStringLength, maxStackLength, seen, depth + 1);
    }
    return base;
  }

  if (Array.isArray(input)) {
    return input.map((item) =>
      sanitizeValue(item, maxStringLength, maxStackLength, seen, depth + 1),
    );
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    const normalized = normalizeKey(key);
    if (HARD_REDACTED_KEYS.has(normalized)) {
      out[key] = '[REDACTED]';
    } else if (TRACEABLE_REDACTED_KEYS.has(normalized)) {
      out[key] = redactTraceableValue(val);
    } else if (STACK_KEYS.has(normalized) && typeof val === 'string') {
      out[key] = truncateString(val, maxStackLength);
    } else {
      out[key] = sanitizeValue(val, maxStringLength, maxStackLength, seen, depth + 1);
    }
  }
  return out;
}

export function sanitizeLogFields(
  input: unknown,
  maxStringLength = 500,
  maxStackLength = 4000,
): unknown {
  return sanitizeValue(input, maxStringLength, maxStackLength, new WeakSet<object>(), 0);
}

const SENSITIVE_QUERY_TOKENS = [
  'token',
  'auth',
  'key',
  'secret',
  'sig',
  'session',
  'sid',
  'ticket',
  'code',
  'jwt',
  'password',
  'passwd',
  'cookie',
  'credential',
] as const;

function isSensitiveQueryKey(rawKey: string): boolean {
  const normalized = normalizeKey(rawKey);
  if (!normalized) {
    return false;
  }
  return SENSITIVE_QUERY_TOKENS.some((token) => normalized === token || normalized.includes(token));
}

const GENERAL_URL_PARTS_RE = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;

function stripAuthorityCredentials(authority: string): string {
  const atIdx = authority.lastIndexOf('@');
  return atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
}

function extractHostFromAuthority(authority: string): string {
  const hostPort = stripAuthorityCredentials(authority);
  if (hostPort.startsWith('[')) {
    const closeIdx = hostPort.indexOf(']');
    return closeIdx > 0 ? hostPort.slice(1, closeIdx) : hostPort;
  }
  const colonIdx = hostPort.lastIndexOf(':');
  return colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort;
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
}

export function extractSafeDomain(rawUrl: string): string {
  const match = GENERAL_URL_PARTS_RE.exec(rawUrl.trim());
  if (!match) {
    return 'unknown';
  }
  const host = extractHostFromAuthority(match[2] ?? '').toLowerCase();
  return host.replace(/[^a-z0-9.-]+/g, '-').slice(0, 128) || 'unknown';
}

export function sanitizeDiagnosticUrl(rawUrl: string, maxLength = 1024): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return '';
  }

  const match = GENERAL_URL_PARTS_RE.exec(trimmed);
  if (match) {
    const scheme = (match[1] ?? '').toLowerCase();
    const authority = stripAuthorityCredentials(match[2] ?? '');
    const pathname = match[3] ?? '';
    const rawSearch = match[4] ?? '';
    const hash = match[5] ?? '';

    let sanitizedSearch = '';
    if (rawSearch.length > 1) {
      const pairs = rawSearch.slice(1).split('&');
      const outPairs: string[] = [];
      for (const pair of pairs) {
        if (!pair) continue;
        const eqIdx = pair.indexOf('=');
        const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
        const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : '';
        const decodedKey = safeDecode(rawKey);
        const decodedVal = safeDecode(rawVal);
        if (isSensitiveQueryKey(decodedKey)) {
          outPairs.push(
            `${encodeURIComponent(decodedKey)}=${encodeURIComponent(`[REDACTED:len=${String(decodedVal.length)}]`)}`,
          );
        } else {
          outPairs.push(pair);
        }
      }
      if (outPairs.length > 0) {
        sanitizedSearch = `?${outPairs.join('&')}`;
      }
    }

    const serialized = `${scheme}://${authority}${pathname}${sanitizedSearch}${hash}`;
    return serialized.length > maxLength ? serialized.slice(0, maxLength) : serialized;
  }

  const scrubbed = trimmed.replace(
    /([?&](?:token|access_token|refresh_token|xsec_token|auth|key|api_key|sig|signature|code|password|passwd|session|sid|ticket)=)([^&#\s]+)/gi,
    (_match, prefix: string, val: string) => `${prefix}[REDACTED:len=${String(val.length)}]`,
  );
  return scrubbed.length > maxLength ? scrubbed.slice(0, maxLength) : scrubbed;
}

export function sanitizeDiagnosticHtml(rawHtml: string, maxChars = 2_000_000): string {
  if (!rawHtml) {
    return '';
  }
  let sanitized = rawHtml.replace(
    /data:(?:image|audio|video|font|application)\/[^"'\s>]{1024,}/gi,
    'data:[stripped-inline-media]',
  );
  sanitized = sanitized.replace(/<input\b[^>]*>/gi, (tag) =>
    tag.replace(/\bvalue\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, 'value="[REDACTED]"'),
  );
  sanitized = sanitized.replace(/<meta\b[^>]+(?:csrf|token)[^>]*>/gi, (tag) =>
    tag.replace(/\bcontent\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, 'content="[REDACTED]"'),
  );
  return sanitized.length > maxChars ? sanitized.slice(0, maxChars) : sanitized;
}
