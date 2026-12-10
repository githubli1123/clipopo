import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { type ServerDb } from '../db/client.js';
import * as schema from '../db/schema.js';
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

  const pool = new pg.Pool({ connectionString: databaseUrl });
  try {
    // Reset test schema so drizzle-kit/api pushSchema does not hit its composite-PK $1/$2 introspection bug
    await pool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
    const { pushSchema } = await import('drizzle-kit/api');
    const { apply } = await pushSchema(schema, drizzle(pool));
    await apply();
  } finally {
    await pool.end();
  }
}

export async function resetTestDatabase(db: ServerDb): Promise<void> {
  await db.execute(sql`TRUNCATE TABLE blobs, documents, devices, users RESTART IDENTITY CASCADE`);
}
