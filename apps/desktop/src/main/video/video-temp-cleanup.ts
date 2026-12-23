import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';

export async function cleanupTempFilesByPrefix(dir: string, prefix: string): Promise<void> {
  if (!prefix) return;
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(
    entries
      .filter((name) => name.startsWith(prefix))
      .map((name) => rm(join(dir, name), { force: true }).catch(() => undefined)),
  );
}

export async function cleanupStaleVideoTempDir(dir: string, logger: LoggerPort): Promise<number> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return 0;
  }
  if (entries.length === 0) {
    return 0;
  }
  let removed = 0;
  for (const name of entries) {
    try {
      await rm(join(dir, name), { recursive: true, force: true });
      removed += 1;
    } catch (error: unknown) {
      logger.warn('failed to remove stale video temp entry', {
        dir,
        name,
        error,
      });
    }
  }
  if (removed > 0) {
    logger.info('cleaned up stale video temp entries on startup', { dir, removed });
  }
  return removed;
}
