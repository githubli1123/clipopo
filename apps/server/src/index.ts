import { createServer } from 'node:http';
import { loadServerEnv } from './env.js';
import { createRequestHandler } from './http.js';
import { createServerLogger } from './logger.js';

const env = loadServerEnv();
const logger = createServerLogger('server');

process.on('uncaughtException', (error) => {
  logger.fatal('uncaughtException in server', { error });
});

process.on('unhandledRejection', (reason) => {
  logger.fatal('unhandledRejection in server', { reason });
});

const server = createServer(createRequestHandler(logger));

server.listen(env.port, '127.0.0.1', () => {
  logger.info('server listening', { host: '127.0.0.1', port: env.port, nodeEnv: env.nodeEnv });
});
