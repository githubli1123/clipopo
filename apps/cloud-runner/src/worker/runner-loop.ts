import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { getDefaultCaptureSiteSpecs } from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import type { SiteSpec } from '@clipopo/shared';
import type { ChromiumPool } from '../browser/chromium-pool.js';
import type { CloudArticleCapturer } from '../browser/playwright-capturer.js';
import type { ServerRunnerClient } from '../client/server-runner-client.js';
import type { EgressProxyConfig } from '../egress/proxy-resolver.js';
import type { RunnerNetworkGuard } from '../security/network-guard.js';
import type { ScratchManager } from '../workspace/scratch-manager.js';
import { executeClaimedArticleJob } from './job-executor.js';

export interface CloudRunnerServiceOptions {
  readonly ownerId: string;
  readonly concurrency: number;
  readonly pollIntervalMs: number;
  readonly captureTimeoutMs: number;
  readonly mediaTimeoutMs: number;
  readonly leaseRenewIntervalMs: number;
  readonly heartbeatFile: string;
  readonly pool: ChromiumPool;
  readonly capturer: CloudArticleCapturer;
  readonly serverClient: ServerRunnerClient;
  readonly networkGuard: RunnerNetworkGuard;
  readonly proxyConfig: EgressProxyConfig;
  readonly scratchManager: ScratchManager;
  readonly logger: LoggerPort;
}

export interface CloudRunnerService {
  start(): Promise<void>;
  stop(): Promise<void>;
}

const SITE_SPECS_REFRESH_MS = 60_000;
const SCRATCH_SWEEP_INTERVAL_MS = 60_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createCloudRunnerService(options: CloudRunnerServiceOptions): CloudRunnerService {
  const { logger, serverClient, scratchManager } = options;
  let running = false;
  let stopping = false;
  let cachedSpecs: readonly SiteSpec[] = getDefaultCaptureSiteSpecs();
  let specsFetchedAtMs = 0;
  let sweepTimer: NodeJS.Timeout | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  const activeWorkers = new Set<Promise<void>>();

  const writeHeartbeat = async (): Promise<void> => {
    try {
      await mkdir(dirname(options.heartbeatFile), { recursive: true });
      await writeFile(
        options.heartbeatFile,
        JSON.stringify({
          ownerId: options.ownerId,
          pid: process.pid,
          ts: new Date().toISOString(),
          activeWorkers: activeWorkers.size,
        }),
        'utf8',
      );
    } catch (err: unknown) {
      logger.warn('failed to update runner heartbeat file', { error: err });
    }
  };

  const getFreshSiteSpecs = async (): Promise<readonly SiteSpec[]> => {
    const now = Date.now();
    if (now - specsFetchedAtMs < SITE_SPECS_REFRESH_MS) {
      return cachedSpecs;
    }
    try {
      const remote = await serverClient.getSiteSpecs();
      if (remote.specs.length > 0) {
        cachedSpecs = remote.specs;
      }
      specsFetchedAtMs = now;
    } catch (err: unknown) {
      logger.warn('failed to refresh site specs from server; keeping cached specs', { error: err });
    }
    return cachedSpecs;
  };

  const runWorkerLoop = async (slot: number): Promise<void> => {
    const slotLog = logger.child({ slot });
    while (running && !stopping) {
      try {
        const claimed = await serverClient.claimNextJob(['article']);
        if (!claimed) {
          await sleep(options.pollIntervalMs);
          continue;
        }
        const siteSpecs = await getFreshSiteSpecs();
        await executeClaimedArticleJob(claimed, {
          capturer: options.capturer,
          serverClient,
          networkGuard: options.networkGuard,
          proxyConfig: options.proxyConfig,
          scratchManager,
          siteSpecs,
          captureTimeoutMs: options.captureTimeoutMs,
          mediaTimeoutMs: options.mediaTimeoutMs,
          leaseRenewIntervalMs: options.leaseRenewIntervalMs,
          logger: slotLog,
        });
      } catch (err: unknown) {
        slotLog.warn('worker poll cycle failed', { error: err });
        await sleep(Math.min(10_000, options.pollIntervalMs * 2));
      }
    }
  };

  return {
    async start(): Promise<void> {
      if (running) return;
      running = true;
      stopping = false;

      const orphans = await scratchManager.sweepOrphanedActive();
      const expired = await scratchManager.sweepExpiredFailed();
      if (orphans > 0 || expired > 0) {
        logger.info('swept scratch directories on startup', { orphans, expired });
      }
      await writeHeartbeat();
      await getFreshSiteSpecs();

      sweepTimer = setInterval(() => {
        void scratchManager.sweepExpiredFailed().catch(() => undefined);
      }, SCRATCH_SWEEP_INTERVAL_MS);
      sweepTimer.unref();

      heartbeatTimer = setInterval(() => {
        void writeHeartbeat();
      }, 15_000);
      heartbeatTimer.unref();

      for (let slot = 1; slot <= options.concurrency; slot++) {
        const loopPromise = runWorkerLoop(slot);
        activeWorkers.add(loopPromise);
        void loopPromise.finally(() => activeWorkers.delete(loopPromise));
      }
      logger.info('cloud runner service started', {
        ownerId: options.ownerId,
        concurrency: options.concurrency,
      });
    },

    async stop(): Promise<void> {
      if (stopping) return;
      stopping = true;
      running = false;
      if (sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      await Promise.allSettled([...activeWorkers]);
      await options.pool.close();
      logger.info('cloud runner service stopped');
    },
  };
}
