import { resolve } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { ServerDb } from './client.js';

export function resolveMigrationsFolder(baseDir: string = import.meta.dirname): string {
  return resolve(baseDir, '..', '..', 'drizzle');
}

export async function runServerMigrations(
  db: ServerDb,
  migrationsFolder: string = resolveMigrationsFolder(),
): Promise<void> {
  await migrate(db, { migrationsFolder });
}
