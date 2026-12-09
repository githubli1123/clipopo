import { serve } from '@hono/node-server';
import { loadServerEnv } from './env.js';
import { createServerApp } from './http.js';
import { createServerLogger } from './logger.js';

const env = loadServerEnv();
const logger = createServerLogger('server');
const app = createServerApp(logger);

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

  const forceTimer = setTimeout(() => {
    logger.warn('server shutdown timed out, forcing exit', { exitCode });
    process.exit(exitCode);
  }, 5_000);
  forceTimer.unref();

  server.close((closeError) => {
    clearTimeout(forceTimer);
    if (closeError) {
      logger.error('error closing server', { error: closeError });
      process.exit(1);
    }
    process.exit(exitCode);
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
