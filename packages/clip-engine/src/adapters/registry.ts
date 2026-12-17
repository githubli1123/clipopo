import type { SiteAdapter } from '../types.js';
import { BUILTIN_SITE_ADAPTERS } from './builtin-adapters.js';

export function findSiteAdapterById(
  id: string | undefined,
  adapters: readonly SiteAdapter[] = BUILTIN_SITE_ADAPTERS,
): SiteAdapter | null {
  if (!id) {
    return null;
  }
  return adapters.find((adapter) => adapter.id === id) ?? null;
}
