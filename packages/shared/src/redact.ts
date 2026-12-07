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
