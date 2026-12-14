import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export type ServerDb = NodePgDatabase<typeof schema>;

export interface PgDbConnection {
  readonly db: ServerDb;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export interface CreatePgDbOptions {
  readonly onPoolError?: (error: Error) => void;
}

export function createPgDb(databaseUrl: string, options?: CreatePgDbOptions): PgDbConnection {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  pool.on('error', (error) => {
    options?.onPoolError?.(error);
  });
  const db = drizzle(pool, { schema });
  return {
    db,
    ping: async () => {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },
    close: async () => {
      await pool.end();
    },
  };
}
