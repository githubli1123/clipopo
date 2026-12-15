import type { SiteAdapter } from '../types.js';
import { BUILTIN_SITE_ADAPTERS } from './builtin-adapters.js';

export function selectSiteAdapter(
  rawUrl: string,
  adapters: readonly SiteAdapter[] = BUILTIN_SITE_ADAPTERS,
): SiteAdapter | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  for (const adapter of adapters) {
    try {
      if (adapter.match(parsed)) {
        return adapter;
      }
    } catch {
      // Ignore faulty adapter matcher
    }
  }
  return null;
}
