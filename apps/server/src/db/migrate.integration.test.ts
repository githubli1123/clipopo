import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { loadDotEnvFiles, loadTestDatabaseUrl } from '../env.js';
import { createPgDb, type PgDbConnection, type ServerDb } from './client.js';
import { assertServerSchema, runServerMigrations } from './migrate.js';

let conn: PgDbConnection;
beforeAll(() => {
  loadDotEnvFiles();
  conn = createPgDb(loadTestDatabaseUrl());
});
afterAll(async () => conn.close());

// Keep even the test database's real migration journal intact across scenarios.
async function isolated(check: (db: ServerDb) => Promise<void>) {
  const rollback = new Error('rollback fixture');
  try {
    await conn.db.transaction(async (tx) => {
      await check(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

it('keeps the fresh install trigger and preserves user data on restart', async () => {
  await isolated(async (db) => {
    await db.execute(
      sql`INSERT INTO users (id, email, password_hash) VALUES ('first', 'first@example.org', 'hash')`,
    );
    await runServerMigrations(db);
    await assertServerSchema(db);
    expect((await db.execute(sql`SELECT id FROM users WHERE id = 'first'`)).rows).toEqual([
      { id: 'first' },
    ]);
    expect(
      (
        await db.execute(sql`
      SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.clip_jobs'::regclass
        AND tgname = 'notify_clip_job_change'
    `)
      ).rows,
    ).toHaveLength(1);
  });
});

it('refuses a different migration history even with automatic migration disabled', async () => {
  await isolated(async (db) => {
    await db.execute(sql`UPDATE drizzle.__drizzle_migrations SET hash = 'older-release'`);
    await expect(assertServerSchema(db)).rejects.toThrow('独立的新库');
    await expect(runServerMigrations(db)).rejects.toThrow('独立的新库');
    expect(
      (await db.execute(sql`SELECT DISTINCT hash FROM drizzle.__drizzle_migrations`)).rows,
    ).toEqual([{ hash: 'older-release' }]);
  });
});

it('leaves an untracked populated database alone', async () => {
  await isolated(async (db) => {
    await db.execute(sql`ALTER SCHEMA drizzle RENAME TO saved_drizzle`);
    await expect(runServerMigrations(db)).rejects.toThrow('独立的新库');
    expect((await db.execute(sql`SELECT to_regnamespace('drizzle') AS journal`)).rows).toEqual([
      { journal: null },
    ]);
  });
});

it('requires initialization before starting with automatic migrations disabled', async () => {
  await isolated(async (db) => {
    await db.execute(sql`ALTER SCHEMA public RENAME TO saved_public`);
    await db.execute(sql`ALTER SCHEMA drizzle RENAME TO saved_drizzle`);
    await db.execute(sql`CREATE SCHEMA public`);
    await expect(assertServerSchema(db)).rejects.toThrow('db:migrate');
  });
});
