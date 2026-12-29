import { createChromiumPool } from './browser/chromium-pool.js';
import { createPlaywrightArticleCapturer } from './browser/playwright-capturer.js';
import { createServerRunnerClient } from './client/server-runner-client.js';
import { loadCloudRunnerEnv, loadDotEnvFiles } from './env.js';
import { createCloudRunnerLogger } from './logger.js';
import { createRunnerNetworkGuard } from './security/network-guard.js';
import { createCloudRunnerService } from './worker/runner-loop.js';
import { createScratchManager } from './workspace/scratch-manager.js';

export { createChromiumPool } from './browser/chromium-pool.js';
export { createPlaywrightArticleCapturer } from './browser/playwright-capturer.js';
export { createServerRunnerClient } from './client/server-runner-client.js';
export { loadCloudRunnerEnv } from './env.js';
export { resolveEgressProxy } from './egress/proxy-resolver.js';
export { createRunnerNetworkGuard } from './security/network-guard.js';
export { executeClaimedArticleJob } from './worker/job-executor.js';
export { createCloudRunnerService } from './worker/runner-loop.js';
export { createScratchManager } from './workspace/scratch-manager.js';

async function main(): Promise<void> {
  loadDotEnvFiles();
  const env = loadCloudRunnerEnv();
  const logger = createCloudRunnerLogger('cloud-runner', { ownerId: env.ownerId });

  const networkGuard = createRunnerNetworkGuard();
  const proxyConfig = {
    defaultProxyUrl: env.defaultProxyUrl,
    proxyGroups: env.proxyGroups,
  };
  const pool = createChromiumPool({
    executablePath: env.chromiumExecutablePath,
    maxJobsPerBrowser: env.maxJobsPerBrowser,
    logger,
  });
  const capturer = createPlaywrightArticleCapturer({
    pool,
    networkGuard,
    proxyConfig,
    logger,
  });
  const serverClient = createServerRunnerClient({
    serverUrl: env.serverUrl,
    runnerToken: env.runnerToken,
    ownerId: env.ownerId,
  });
  const scratchManager = createScratchManager({
    rootDir: env.scratchDir,
    failedTtlMs: env.failedScratchTtlMs,
  });

  const service = createCloudRunnerService({
    ownerId: env.ownerId,
    concurrency: env.concurrency,
    pollIntervalMs: env.pollIntervalMs,
    captureTimeoutMs: env.captureTimeoutMs,
    mediaTimeoutMs: env.mediaTimeoutMs,
    leaseRenewIntervalMs: env.leaseRenewIntervalMs,
    heartbeatFile: env.heartbeatFile,
    pool,
    capturer,
    serverClient,
    networkGuard,
    proxyConfig,
    scratchManager,
    logger,
  });

  let shuttingDown = false;
  const shutdown = (reason: string, exitCode: number): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('cloud runner shutting down', { reason, exitCode });
    const forceTimer = setTimeout(() => {
      logger.warn('cloud runner shutdown timed out, forcing exit', { exitCode });
      process.exit(exitCode);
    }, 10_000);
    forceTimer.unref();

    void service
      .stop()
      .then(() => {
        clearTimeout(forceTimer);
        process.exit(exitCode);
      })
      .catch((error: unknown) => {
        logger.error('cloud runner shutdown failed', { error });
        clearTimeout(forceTimer);
        process.exit(1);
      });
  };

  process.on('SIGINT', () => shutdown('SIGINT', 0));
  process.on('SIGTERM', () => shutdown('SIGTERM', 0));
  process.on('uncaughtException', (error) => {
    logger.fatal('uncaughtException in cloud-runner', { error });
    shutdown('uncaughtException', 1);
  });
  process.on('unhandledRejection', (reason) => {
    logger.fatal('unhandledRejection in cloud-runner', { reason });
    shutdown('unhandledRejection', 1);
  });

  await service.start();
}

const isMainEntry =
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('/dist/index.js') || process.argv[1].endsWith('/src/index.ts'));

if (isMainEntry) {
  void main();
}
