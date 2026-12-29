import { sql } from 'drizzle-orm';
import pg from 'pg';
import { createPgDb, type ServerDb } from '../db/client.js';
import { runServerMigrations } from '../db/migrate.js';
import { assertSafeTestDatabaseUrl } from '../env.js';

export async function ensureTestDatabaseAndSchema(databaseUrl: string): Promise<void> {
  const { dbName, adminUrl, host } = assertSafeTestDatabaseUrl(databaseUrl);

  const adminClient = new pg.Client({ connectionString: adminUrl });
  try {
    await adminClient.connect();
  } catch (error) {
    throw new Error(
      `Failed to connect to PostgreSQL at ${host}. Start Docker Postgres ("docker compose up -d") or set TEST_DATABASE_URL.`,
      { cause: error },
    );
  }

  try {
    const existing = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      dbName,
    ]);
    if (existing.rowCount === 0) {
      await adminClient.query(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await adminClient.end();
  }

  const resetPool = new pg.Pool({ connectionString: databaseUrl });
  try {
    // Reset both public and drizzle schemas so SQL migrations apply cleanly on every run
    await resetPool.query(
      'DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;',
    );
  } finally {
    await resetPool.end();
  }

  const pgConn = createPgDb(databaseUrl);
  try {
    await runServerMigrations(pgConn.db);
  } finally {
    await pgConn.close();
  }
}

export async function resetTestDatabase(db: ServerDb): Promise<void> {
  await db.execute(
    sql`TRUNCATE TABLE clip_job_checkpoints, clip_jobs, site_egress_policies, clip_failure_reports, blobs, documents, devices, users RESTART IDENTITY CASCADE`,
  );
}
