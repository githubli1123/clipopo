import { loadDotEnvFiles, loadServerEnv } from '../env.js';
import { createServerLogger } from '../logger.js';
import { createPgDb } from './client.js';
import { runServerMigrations } from './migrate.js';

async function main(): Promise<void> {
  loadDotEnvFiles();
  const env = loadServerEnv();
  const logger = createServerLogger('server-migrate');
  const pgConn = createPgDb(env.databaseUrl, {
    onPoolError: (error) => logger.error('postgres pool error during migration', { error }),
  });

  try {
    await runServerMigrations(pgConn.db);
    logger.info('database migrations applied successfully');
  } finally {
    await pgConn.close();
  }
}

void main();
