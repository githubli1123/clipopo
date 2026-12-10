import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { createRuleRegistry } from './clip/rule-registry.js';
import { createPgDb } from './db/client.js';
import { loadDotEnvFiles, loadServerEnv } from './env.js';
import { createServerApp } from './http.js';
import { createServerLogger } from './logger.js';
import { createPgRepositories } from './repositories/pg-repositories.js';
import { createCloudBlobStorage } from './storage/factory.js';

async function main(): Promise<void> {
  loadDotEnvFiles();
  const env = loadServerEnv();
  const logger = createServerLogger('server');

  if (env.nodeEnv === 'production' && !env.jwtSecret) {
    throw new Error('Production startup requires JWT_SECRET');
  }

  const pgConn = createPgDb(env.databaseUrl);
  logger.info('connected postgresql repository');
  const repos = createPgRepositories(pgConn.db);

  const jwtSecret = env.jwtSecret ?? randomBytes(32).toString('hex');
  if (!env.jwtSecret) {
    logger.warn('JWT_SECRET not set; generated ephemeral dev signing key');
  }

  const blobStorage = createCloudBlobStorage(env);
  const ruleRegistry = await createRuleRegistry(logger, env.clipRulesDir);

  const app = createServerApp(logger, {
    jwtSecret,
    repos,
    blobStorage,
    ruleRegistry,
    cors: {
      allowedOrigins: env.corsAllowedOrigins,
      nodeEnv: env.nodeEnv,
    },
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
    ruleRegistry.close();

    const forceTimer = setTimeout(() => {
      logger.warn('server shutdown timed out, forcing exit', { exitCode });
      process.exit(exitCode);
    }, 5_000);
    forceTimer.unref();

    server.close((closeError) => {
      void (async () => {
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
