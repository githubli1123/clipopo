import { createHash } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getDefaultRules, parseRulesJson } from '@clipopo/clip-engine';
import type { LoggerPort } from '@clipopo/core';
import type { CleanRule } from '@clipopo/shared';

export interface RuleRegistry {
  getRules(): readonly CleanRule[];
  getVersion(): string;
  reload(): Promise<void>;
  close(): void;
}

function computeRulesVersion(rules: readonly CleanRule[]): string {
  return createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 16);
}

async function loadDirectoryOverrides(rulesDir: string, logger: LoggerPort): Promise<CleanRule[]> {
  let entries: string[];
  try {
    entries = (await readdir(rulesDir)).filter((f) => f.endsWith('.json')).sort();
  } catch (error: unknown) {
    logger.warn('clip rules override directory unavailable; using builtin rules', {
      rulesDir,
      error,
    });
    return [];
  }

  const overrides: CleanRule[] = [];
  for (const file of entries) {
    const filePath = join(rulesDir, file);
    try {
      const raw = await readFile(filePath, 'utf8');
      const parsed = parseRulesJson(raw);
      for (const errMsg of parsed.errors) {
        logger.warn('rejected clip rule override', { filePath, reason: errMsg });
      }
      overrides.push(...parsed.rules);
    } catch (error: unknown) {
      logger.warn('failed to read clip rule override file', { filePath, error });
    }
  }
  return overrides;
}

export async function createRuleRegistry(
  logger: LoggerPort,
  rulesDir?: string,
): Promise<RuleRegistry> {
  let activeRules: CleanRule[] = getDefaultRules();
  let version = computeRulesVersion(activeRules);
  let watcher: FSWatcher | null = null;
  let debounceTimer: NodeJS.Timeout | null = null;

  const reload = async (): Promise<void> => {
    const byMatch = new Map<string, CleanRule>();
    for (const rule of getDefaultRules()) {
      byMatch.set(rule.match, rule);
    }
    if (rulesDir) {
      const overrides = await loadDirectoryOverrides(rulesDir, logger);
      for (const rule of overrides) {
        byMatch.set(rule.match, rule);
      }
    }
    activeRules = [...byMatch.values()];
    version = computeRulesVersion(activeRules);
    logger.info('clip rules reloaded', { count: activeRules.length, version });
  };

  await reload();

  if (rulesDir) {
    try {
      watcher = watch(rulesDir, () => {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
          void reload().catch((error: unknown) => {
            logger.warn('failed to hot-reload clip rules', { rulesDir, error });
          });
        }, 300);
        debounceTimer.unref();
      });
    } catch (error: unknown) {
      logger.warn('clip rules watch unavailable', { rulesDir, error });
    }
  }

  return {
    getRules: () => activeRules,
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
