import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { ServerDb } from './client.js';

export function resolveMigrationsFolder(baseDir: string = import.meta.dirname): string {
  return resolve(baseDir, '..', '..', 'drizzle');
}

const incompatible =
  '数据库不属于当前版本的 Clipopo，请检查 DATABASE_URL 并使用独立的新库。请勿清空旧库。';

// Drizzle normally decides what to run by timestamp alone. Check the full prefix
// before allowing the first migration of this release to touch an existing DB.
async function hasPendingMigrations(db: ServerDb, migrationsFolder: string): Promise<boolean> {
  const expected = readMigrationFiles({ migrationsFolder });
  if (!expected.length) throw new Error('缺少 Clipopo 数据库初始化脚本');
  const probe = await db.execute<{ tracked: boolean; populated: boolean }>(sql`
    SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS tracked,
      EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace) AS populated
  `);
  const { tracked, populated } = probe.rows[0]!;
  const applied = tracked
    ? (
        await db.execute<{ hash: string; created_at: string }>(sql`
        SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id
      `)
      ).rows
    : [];
  const hasHistory = applied.length > 0;
  if (populated !== hasHistory) throw new Error(incompatible);
  for (const [index, entry] of applied.entries()) {
    const file = expected[index];
    if (!file || file.hash !== entry.hash || file.folderMillis !== Number(entry.created_at)) {
      throw new Error(incompatible);
    }
  }
  return applied.length < expected.length;
}

export async function assertServerSchema(
  db: ServerDb,
  migrationsFolder: string = resolveMigrationsFolder(),
): Promise<void> {
  if (await hasPendingMigrations(db, migrationsFolder)) {
    throw new Error('数据库尚未就绪，请先执行 pnpm --filter @clipopo/server db:migrate');
  }
}

export async function runServerMigrations(
  db: ServerDb,
  migrationsFolder: string = resolveMigrationsFolder(),
): Promise<void> {
  if (await hasPendingMigrations(db, migrationsFolder)) {
    await migrate(db, { migrationsFolder });
    await assertServerSchema(db, migrationsFolder);
  }
}
