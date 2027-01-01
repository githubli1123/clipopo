export type ParsedByteRange =
  | { readonly kind: 'ignored' }
  | { readonly kind: 'unsatisfiable' }
  | { readonly kind: 'range'; readonly start: number; readonly endInclusive: number };

export function parseByteRange(rangeHeader: string, totalSize: number): ParsedByteRange {
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) {
    return { kind: 'ignored' };
  }
  const spec = trimmed.slice('bytes='.length).trim();
  if (!spec || spec.includes(',')) {
    return { kind: 'ignored' };
  }
  if (totalSize <= 0) {
    return { kind: 'unsatisfiable' };
  }

  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) {
    return { kind: 'unsatisfiable' };
  }

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (startStr === '') {
    if (!/^\d+$/.test(endStr)) {
      return { kind: 'unsatisfiable' };
    }
    const suffixLen = Number.parseInt(endStr, 10);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) {
      return { kind: 'unsatisfiable' };
    }
    const start = Math.max(0, totalSize - suffixLen);
    return { kind: 'range', start, endInclusive: totalSize - 1 };
  }

  if (!/^\d+$/.test(startStr)) {
    return { kind: 'unsatisfiable' };
  }
  const start = Number.parseInt(startStr, 10);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return { kind: 'unsatisfiable' };
  }

  if (endStr === '') {
    return { kind: 'range', start, endInclusive: totalSize - 1 };
  }
  if (!/^\d+$/.test(endStr)) {
    return { kind: 'unsatisfiable' };
  }
  const rawEnd = Number.parseInt(endStr, 10);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) {
    return { kind: 'unsatisfiable' };
  }

  return { kind: 'range', start, endInclusive: Math.min(rawEnd, totalSize - 1) };
}
