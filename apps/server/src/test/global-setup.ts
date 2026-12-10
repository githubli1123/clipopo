import { loadDotEnvFiles, loadTestDatabaseUrl } from '../env.js';
import { ensureTestDatabaseAndSchema } from './test-db.js';

export async function setup(): Promise<void> {
  loadDotEnvFiles();
  const testDbUrl = loadTestDatabaseUrl();
  await ensureTestDatabaseAndSchema(testDbUrl);
}
