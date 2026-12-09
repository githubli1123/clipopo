import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export type ServerDb = NodePgDatabase<typeof schema>;

export interface PgDbConnection {
  readonly db: ServerDb;
  close(): Promise<void>;
}

export function createPgDb(databaseUrl: string): PgDbConnection {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const db = drizzle(pool, { schema });
  return {
    db,
    close: async () => {
      await pool.end();
    },
  };
}
