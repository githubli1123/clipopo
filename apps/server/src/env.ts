import { z } from 'zod';

const ServerEnvSchema = z.object({
  CLIPOPO_SERVER_HOST: z.string().min(1).default('127.0.0.1'),
  CLIPOPO_SERVER_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  NODE_ENV: z.string().min(1).default('development'),
  DATABASE_URL: z.string().min(1).optional(),
  JWT_SECRET: z.string().min(16).optional(),
  BLOB_STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  BLOB_LOCAL_DIR: z.string().min(1).default('./data/blobs'),
  CLIP_RULES_DIR: z.string().min(1).optional(),
  S3_ENDPOINT: z.string().min(1).optional(),
  S3_BUCKET: z.string().min(1).optional(),
  S3_REGION: z.string().min(1).default('auto'),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  CORS_ALLOWED_ORIGINS: z.string().optional(),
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
  readonly clipRulesDir: string | undefined;
  readonly s3Endpoint: string | undefined;
  readonly s3Bucket: string | undefined;
  readonly s3Region: string;
  readonly s3AccessKeyId: string | undefined;
  readonly s3SecretAccessKey: string | undefined;
  readonly corsAllowedOrigins: readonly string[];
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
    CLIP_RULES_DIR: emptyToUndefined(rawEnv['CLIP_RULES_DIR']),
    S3_ENDPOINT: emptyToUndefined(rawEnv['S3_ENDPOINT']),
    S3_BUCKET: emptyToUndefined(rawEnv['S3_BUCKET']),
    S3_REGION: emptyToUndefined(rawEnv['S3_REGION']),
    S3_ACCESS_KEY_ID: emptyToUndefined(rawEnv['S3_ACCESS_KEY_ID']),
    S3_SECRET_ACCESS_KEY: emptyToUndefined(rawEnv['S3_SECRET_ACCESS_KEY']),
    CORS_ALLOWED_ORIGINS: emptyToUndefined(rawEnv['CORS_ALLOWED_ORIGINS']),
  });

  const corsAllowedOrigins = parsed.CORS_ALLOWED_ORIGINS
    ? parsed.CORS_ALLOWED_ORIGINS.split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : [];

  return {
    host: parsed.CLIPOPO_SERVER_HOST,
    port: parsed.CLIPOPO_SERVER_PORT,
    nodeEnv: parsed.NODE_ENV,
    databaseUrl: parsed.DATABASE_URL,
    jwtSecret: parsed.JWT_SECRET,
    blobStorageDriver: parsed.BLOB_STORAGE_DRIVER,
    blobLocalDir: parsed.BLOB_LOCAL_DIR,
    clipRulesDir: parsed.CLIP_RULES_DIR,
    s3Endpoint: parsed.S3_ENDPOINT,
    s3Bucket: parsed.S3_BUCKET,
    s3Region: parsed.S3_REGION,
    s3AccessKeyId: parsed.S3_ACCESS_KEY_ID,
    s3SecretAccessKey: parsed.S3_SECRET_ACCESS_KEY,
    corsAllowedOrigins,
  };
}
