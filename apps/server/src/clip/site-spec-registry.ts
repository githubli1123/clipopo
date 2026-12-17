import { createHash } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseSiteSpecOverridesWithDomCheck } from '@clipopo/clip-engine';
import type { LoggerPort } from '@clipopo/core';
import type { SiteSpec, SiteSpecOverride } from '@clipopo/shared';
import { getDefaultSiteSpecs, mergeSiteSpecs } from '@clipopo/site-specs';

export interface SiteSpecRegistry {
  getSpecs(): readonly SiteSpec[];
  getVersion(): string;
  reload(): Promise<void>;
  close(): void;
}

function computeSiteSpecsVersion(specs: readonly SiteSpec[]): string {
  return createHash('sha256').update(JSON.stringify(specs)).digest('hex').slice(0, 16);
}

async function loadDirectoryOverrides(
  overridesDir: string,
  logger: LoggerPort,
): Promise<SiteSpecOverride[]> {
  let entries: string[];
  try {
    entries = (await readdir(overridesDir)).filter((f) => f.endsWith('.json')).sort();
  } catch (error: unknown) {
    logger.warn('site spec overrides directory unavailable; using builtin specs', {
      overridesDir,
      error,
    });
    return [];
  }

  const overrides: SiteSpecOverride[] = [];
  for (const file of entries) {
    const filePath = join(overridesDir, file);
    try {
      const raw = await readFile(filePath, 'utf8');
      const parsed = parseSiteSpecOverridesWithDomCheck(raw);
      for (const errMsg of parsed.errors) {
        logger.warn('rejected site spec override', { filePath, reason: errMsg });
      }
      overrides.push(...parsed.overrides);
    } catch (error: unknown) {
      logger.warn('failed to read site spec override file', { filePath, error });
    }
  }
  return overrides;
}

export async function createSiteSpecRegistry(
  logger: LoggerPort,
  overridesDir?: string,
): Promise<SiteSpecRegistry> {
  let activeSpecs: SiteSpec[] = getDefaultSiteSpecs();
  let version = computeSiteSpecsVersion(activeSpecs);
  let watcher: FSWatcher | null = null;
  let debounceTimer: NodeJS.Timeout | null = null;

  const reload = async (): Promise<void> => {
    const base = getDefaultSiteSpecs();
    const overrides = overridesDir ? await loadDirectoryOverrides(overridesDir, logger) : [];
    activeSpecs = overrides.length > 0 ? mergeSiteSpecs(base, overrides) : base;
    version = computeSiteSpecsVersion(activeSpecs);
    logger.info('site specs reloaded', { count: activeSpecs.length, version });
  };

  await reload();

  if (overridesDir) {
    try {
      watcher = watch(overridesDir, () => {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
          void reload().catch((error: unknown) => {
            logger.warn('failed to hot-reload site specs', { overridesDir, error });
          });
        }, 300);
        debounceTimer.unref();
      });
    } catch (error: unknown) {
      logger.warn('site specs watch unavailable', { overridesDir, error });
    }
  }

  return {
    getSpecs: () => activeSpecs,
    getVersion: () => version,
    reload,
    close: () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (watcher) {
        watcher.close();
        watcher = null;
      }
    },
  };
}
