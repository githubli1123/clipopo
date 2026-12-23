import type { CloudBlobStoragePort, LoggerPort } from '@clipopo/core';
import type { DiagnosticsRepository } from '../repositories/types.js';

export interface DiagnosticsRetentionConfig {
  readonly retentionDays: number;
  readonly maxReports: number;
  readonly maxTotalBytes: number;
}

export interface DiagnosticsJanitor {
  runOnce(): Promise<{ readonly deletedReports: number; readonly removedBlobs: number }>;
  scheduleBackgroundCheck(): void;
  startPeriodic(): void;
  stop(): void;
}

const DEFAULT_STARTUP_DELAY_MS = 60_000;
const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function createDiagnosticsJanitor(deps: {
  readonly repo: DiagnosticsRepository;
  readonly blobStorage: CloudBlobStoragePort;
  readonly logger: LoggerPort;
  readonly config: DiagnosticsRetentionConfig;
  readonly now?: () => Date;
}): DiagnosticsJanitor {
  const now = deps.now ?? (() => new Date());
  let activeRun: Promise<{
    readonly deletedReports: number;
    readonly removedBlobs: number;
  }> | null = null;
  let startupTimer: NodeJS.Timeout | null = null;
  let intervalTimer: NodeJS.Timeout | null = null;

  async function executePrune(): Promise<{
    readonly deletedReports: number;
    readonly removedBlobs: number;
  }> {
    try {
      const cutoffDate = new Date(now().getTime() - deps.config.retentionDays * 86_400_000);
      const pruned = await deps.repo.pruneReports({
        cutoffDate,
        maxReports: deps.config.maxReports,
        maxTotalBytes: deps.config.maxTotalBytes,
      });

      let removedBlobs = 0;
      for (const storageKey of pruned.orphanedStorageKeys) {
        const res = await deps.blobStorage.remove(storageKey);
        if (res.ok) {
          removedBlobs += 1;
        } else {
          deps.logger.warn('failed to remove orphaned diagnostic bundle', {
            storageKey,
            error: res.error,
          });
        }
      }

      if (pruned.deletedReportCount > 0 || removedBlobs > 0) {
        deps.logger.info('diagnostics janitor pruned old failure reports', {
          deletedReports: pruned.deletedReportCount,
          removedBlobs,
        });
      }
      return { deletedReports: pruned.deletedReportCount, removedBlobs };
    } catch (error: unknown) {
      deps.logger.warn('diagnostics janitor run failed', { error });
      return { deletedReports: 0, removedBlobs: 0 };
    }
  }

  function runOnce(): Promise<{
    readonly deletedReports: number;
    readonly removedBlobs: number;
  }> {
    if (activeRun) {
      return activeRun;
    }
    activeRun = executePrune().finally(() => {
      activeRun = null;
    });
    return activeRun;
  }

  function scheduleBackgroundCheck(): void {
    void runOnce();
  }

  function startPeriodic(): void {
    if (startupTimer || intervalTimer) {
      return;
    }
    startupTimer = setTimeout(() => {
      startupTimer = null;
      void runOnce();
    }, DEFAULT_STARTUP_DELAY_MS);
    startupTimer.unref();

    intervalTimer = setInterval(() => {
      void runOnce();
    }, DEFAULT_INTERVAL_MS);
    intervalTimer.unref();
  }

  function stop(): void {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (intervalTimer) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
  }

  return { runOnce, scheduleBackgroundCheck, startPeriodic, stop };
}
