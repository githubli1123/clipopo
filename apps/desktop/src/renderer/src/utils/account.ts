export function normalizeServerUrl(raw: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin.toLowerCase()}${path === '/' ? '' : path}`;
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}
