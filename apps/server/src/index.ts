// PLACEHOLDER (Day 0): Minimal single-process HTTP bootstrap.
// REPLACE TRIGGER: Replace alongside http.ts when adopting a formal HTTP framework in Step 2.
import { createServer } from 'node:http';
import { loadServerEnv } from './env.js';
import { createRequestHandler } from './http.js';
import { createServerLogger } from './logger.js';

const env = loadServerEnv();
const logger = createServerLogger('server');
const server = createServer(createRequestHandler(logger));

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

server.listen(env.port, '127.0.0.1', () => {
  logger.info('server listening', { host: '127.0.0.1', port: env.port, nodeEnv: env.nodeEnv });
});
