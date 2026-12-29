import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface JobScratchHandle {
  readonly jobId: string;
  readonly leaseId: string;
  readonly dir: string;
}

export interface ScratchManager {
  acquire(jobId: string, leaseId: string): Promise<JobScratchHandle>;
  complete(handle: JobScratchHandle): Promise<void>;
  fail(
    handle: JobScratchHandle,
    summary: { readonly stage: string; readonly reason: string },
  ): Promise<void>;
  sweepExpiredFailed(nowMs?: number): Promise<number>;
  sweepOrphanedActive(): Promise<number>;
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'job';
}

export function createScratchManager(options: {
  readonly rootDir: string;
  readonly failedTtlMs: number;
  readonly nowMs?: () => number;
}): ScratchManager {
  const activeRoot = join(options.rootDir, 'active');
  const failedRoot = join(options.rootDir, 'failed');
  const nowMs = options.nowMs ?? (() => Date.now());

  const ensureRoots = async (): Promise<void> => {
    await mkdir(activeRoot, { recursive: true });
    await mkdir(failedRoot, { recursive: true });
  };

  return {
    async acquire(jobId: string, leaseId: string): Promise<JobScratchHandle> {
      await ensureRoots();
      const dir = join(activeRoot, `${sanitizeSegment(jobId)}_${sanitizeSegment(leaseId)}`);
      await mkdir(dir, { recursive: true });
      return { jobId, leaseId, dir };
    },

    async complete(handle: JobScratchHandle): Promise<void> {
      await rm(handle.dir, { recursive: true, force: true });
    },

    async fail(
      handle: JobScratchHandle,
      summary: { readonly stage: string; readonly reason: string },
    ): Promise<void> {
      await rm(handle.dir, { recursive: true, force: true });
      await ensureRoots();
      const ts = nowMs();
      const failedDir = join(failedRoot, `${String(ts)}_${sanitizeSegment(handle.jobId)}`);
      await mkdir(failedDir, { recursive: true });
      const marker = {
        jobId: handle.jobId,
        leaseId: handle.leaseId,
        stage: summary.stage,
        reason: summary.reason.slice(0, 500),
        failedAt: new Date(ts).toISOString(),
        expiresAt: new Date(ts + options.failedTtlMs).toISOString(),
      };
      await writeFile(join(failedDir, 'failure.json'), JSON.stringify(marker, null, 2), 'utf8');
    },

    async sweepExpiredFailed(currentMs?: number): Promise<number> {
      const now = currentMs ?? nowMs();
      let entries: string[];
      try {
        entries = await readdir(failedRoot);
      } catch {
        return 0;
      }
      let removed = 0;
      for (const entry of entries) {
        const entryPath = join(failedRoot, entry);
        const prefixTs = Number.parseInt(entry.split('_')[0] ?? '', 10);
        let createdMs = Number.isFinite(prefixTs) ? prefixTs : 0;
        if (!createdMs) {
          try {
            const info = await stat(entryPath);
            createdMs = info.mtimeMs;
          } catch {
            continue;
          }
        }
        if (now - createdMs >= options.failedTtlMs) {
          await rm(entryPath, { recursive: true, force: true });
          removed += 1;
        }
      }
      return removed;
    },

    async sweepOrphanedActive(): Promise<number> {
      let entries: string[];
      try {
        entries = await readdir(activeRoot);
      } catch {
        return 0;
      }
      let removed = 0;
      for (const entry of entries) {
        await rm(join(activeRoot, entry), { recursive: true, force: true });
        removed += 1;
      }
      return removed;
    },
  };
}
