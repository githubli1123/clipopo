import { serve } from '@hono/node-server';
import { DashScope } from './ai/dashscope.js';
import { JobAiGateway } from './ai/gateway.js';
import { createSiteSpecRegistry } from './clip/site-spec-registry.js';
import { createPgDb } from './db/client.js';
import { assertServerSchema, runServerMigrations } from './db/migrate.js';
import { createDiagnosticsJanitor } from './diagnostics/diagnostics-janitor.js';
import { loadDotEnvFiles, loadServerEnv } from './env.js';
import { createServerApp } from './http.js';
import { startMobilePush } from './jobs/mobile-push.js';
import { createServerLogger } from './logger.js';
import { createPgRepositories } from './repositories/pg-repositories.js';
import { CosReleaseStore } from './releases/cos-release-store.js';
import { createCloudBlobStorage } from './storage/factory.js';

async function main(): Promise<void> {
  loadDotEnvFiles();
  const env = loadServerEnv();
  const logger = createServerLogger('server');

  const pgConn = createPgDb(env.databaseUrl, {
    onPoolError: (error) => logger.error('unexpected idle postgres pool error', { error }),
  });
  try {
    if (env.autoRunMigrations) {
      await runServerMigrations(pgConn.db);
    } else {
      await assertServerSchema(pgConn.db);
    }
    logger.info('postgresql schema ready');
  } catch (error) {
    await pgConn.close();
    throw error;
  }

  const repos = createPgRepositories(pgConn.db);

  const blobStorage = createCloudBlobStorage(env);
  const releaseStore =
    env.cosBucket && env.cosSecretId && env.cosSecretKey
      ? new CosReleaseStore({
          endpoint: env.cosEndpoint,
          bucket: env.cosBucket,
          region: env.cosRegion,
          accessKeyId: env.cosSecretId,
          secretAccessKey: env.cosSecretKey,
          releasePrefix: env.cosReleasePrefix,
          presignExpiresInSeconds: env.releasePresignExpiresSec,
          forcePathStyle: false,
        })
      : undefined;
  logger.info(
    releaseStore
      ? 'desktop release updater endpoint enabled'
      : 'desktop release updater endpoint disabled (missing COS env)',
  );
  const siteSpecRegistry = await createSiteSpecRegistry(logger, env.clipSiteSpecsDir);
  const diagnosticsJanitor = createDiagnosticsJanitor({
    repo: repos.diagnostics,
    blobStorage,
    logger,
    config: {
      retentionDays: env.diagnosticsRetentionDays,
      maxReports: env.diagnosticsMaxReports,
      maxTotalBytes: env.diagnosticsMaxTotalMb * 1024 * 1024,
    },
  });
  diagnosticsJanitor.startPeriodic();
  const stopPush = startMobilePush(pgConn.db, logger, env.expoAccessToken);

  const s3PresignConfig =
    env.blobStorageDriver === 's3' &&
    env.s3Endpoint &&
    env.s3Bucket &&
    env.s3AccessKeyId &&
    env.s3SecretAccessKey
      ? {
          endpoint: env.s3Endpoint,
          bucket: env.s3Bucket,
          region: env.s3Region,
          accessKeyId: env.s3AccessKeyId,
          secretAccessKey: env.s3SecretAccessKey,
          forcePathStyle: env.s3ForcePathStyle,
          expiresInSeconds: env.blobPresignExpiresSec,
        }
      : undefined;

  const ai = new JobAiGateway(pgConn.db, env.ai, new DashScope(env.ai, blobStorage));
  const stopAi = ai.start(logger);
  const app = createServerApp(logger, {
    ai,
    jwtSecret: env.jwtSecret,
    repos,
    blobStorage,
    siteSpecRegistry,
    checkDatabaseReady: () => pgConn.ping(),
    trustProxy: env.trustProxy,
    allowRegistration: env.allowRegistration,
    registrationInviteCode: env.registrationInviteCode,
    runnerToken: env.runnerToken,
    blobPresignExpiresSec: env.blobPresignExpiresSec,
    s3PresignConfig,
    cors: {
      allowedOrigins: env.corsAllowedOrigins,
      nodeEnv: env.nodeEnv,
    },
    diagnostics: {
      adminEmails: env.diagnosticsAdminEmails,
      retentionDays: env.diagnosticsRetentionDays,
      maxReports: env.diagnosticsMaxReports,
      maxTotalBytes: env.diagnosticsMaxTotalMb * 1024 * 1024,
      janitor: diagnosticsJanitor,
    },
    releaseStore,
  });

  const server = serve(
    {
      fetch: app.fetch,
      hostname: env.host,
      port: env.port,
    },
    (info) => {
      logger.info('server listening', {
        host: env.host,
        port: info.port,
        nodeEnv: env.nodeEnv,
        blobStorageDriver: env.blobStorageDriver,
      });
    },
  );

  let shuttingDown = false;

  function shutdown(reason: string, exitCode: number): void {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info('server shutting down', { reason, exitCode });
    diagnosticsJanitor.stop();
    const stopped = Promise.all([stopPush(), stopAi()]);
    siteSpecRegistry.close();

    const forceTimer = setTimeout(() => {
      logger.warn('server shutdown timed out, forcing exit', { exitCode });
      process.exit(exitCode);
    }, 5_000);
    forceTimer.unref();

    server.close((closeError) => {
      void (async () => {
        await stopped;
        await pgConn.close().catch((pgErr: unknown) => {
          logger.error('error closing postgres pool', { error: pgErr });
        });
        clearTimeout(forceTimer);
        if (closeError) {
          logger.error('error closing server', { error: closeError });
          process.exit(1);
        }
        process.exit(exitCode);
      })();
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT', 0));
  process.on('SIGTERM', () => shutdown('SIGTERM', 0));
  process.on('uncaughtException', (error) => {
    logger.fatal('uncaughtException in server', { error });
    shutdown('uncaughtException', 1);
  });
  process.on('unhandledRejection', (reason) => {
    logger.fatal('unhandledRejection in server', { reason });
    shutdown('unhandledRejection', 1);
  });
}

void main();
