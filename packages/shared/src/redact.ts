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
      base['stack'] = truncateString(input.stack, maxStringLength);
    }
    if ('cause' in input && input.cause !== undefined) {
      base['cause'] = sanitizeValue(input.cause, maxStringLength, seen, depth + 1);
    }
    return base;
  }

  if (Array.isArray(input)) {
    return input.map((item) => sanitizeValue(item, maxStringLength, seen, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    const normalized = normalizeKey(key);
    if (HARD_REDACTED_KEYS.has(normalized)) {
      out[key] = '[REDACTED]';
    } else if (TRACEABLE_REDACTED_KEYS.has(normalized)) {
      out[key] = redactTraceableValue(val);
    } else {
      out[key] = sanitizeValue(val, maxStringLength, seen, depth + 1);
    }
  }
  return out;
}

export function sanitizeLogFields(input: unknown, maxStringLength = 500): unknown {
  return sanitizeValue(input, maxStringLength, new WeakSet<object>(), 0);
}
