import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

for (const candidate of [resolve('.env'), resolve('../../.env')]) {
  if (existsSync(candidate)) {
    process.loadEnvFile(candidate);
  }
}

export default {
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env['DATABASE_URL'] ?? 'postgres://clipopo:clipopo_dev@127.0.0.1:5432/clipopo',
  },
};
