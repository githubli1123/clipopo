import { z } from 'zod';

const ServerEnvSchema = z.object({
  CLIPOPO_SERVER_HOST: z.string().min(1).default('127.0.0.1'),
  CLIPOPO_SERVER_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  NODE_ENV: z.string().min(1).default('development'),
  DATABASE_URL: z.string().min(1).optional(),
  JWT_SECRET: z.string().min(16).optional(),
  BLOB_STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  BLOB_LOCAL_DIR: z.string().min(1).default('./data/blobs'),
});

export type BlobStorageDriver = 'local' | 's3';

export interface ServerEnv {
  readonly host: string;
  readonly port: number;
  readonly nodeEnv: string;
  readonly databaseUrl: string | undefined;
  readonly jwtSecret: string | undefined;
  readonly blobStorageDriver: BlobStorageDriver;
  readonly blobLocalDir: string;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  return value === '' ? undefined : value;
}

export function loadServerEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): ServerEnv {
  const parsed = ServerEnvSchema.parse({
    CLIPOPO_SERVER_HOST: emptyToUndefined(rawEnv['CLIPOPO_SERVER_HOST']),
    CLIPOPO_SERVER_PORT: emptyToUndefined(rawEnv['CLIPOPO_SERVER_PORT']),
    NODE_ENV: emptyToUndefined(rawEnv['NODE_ENV']),
    DATABASE_URL: emptyToUndefined(rawEnv['DATABASE_URL']),
    JWT_SECRET: emptyToUndefined(rawEnv['JWT_SECRET']),
    BLOB_STORAGE_DRIVER: emptyToUndefined(rawEnv['BLOB_STORAGE_DRIVER']),
    BLOB_LOCAL_DIR: emptyToUndefined(rawEnv['BLOB_LOCAL_DIR']),
  });

  return {
    host: parsed.CLIPOPO_SERVER_HOST,
    port: parsed.CLIPOPO_SERVER_PORT,
    nodeEnv: parsed.NODE_ENV,
    databaseUrl: parsed.DATABASE_URL,
    jwtSecret: parsed.JWT_SECRET,
    blobStorageDriver: parsed.BLOB_STORAGE_DRIVER,
    blobLocalDir: parsed.BLOB_LOCAL_DIR,
  };
}
