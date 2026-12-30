import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { z } from 'zod';

export const DEFAULT_TEST_DATABASE_URL =
  'postgres://clipopo:clipopo_dev@127.0.0.1:5432/clipopo_test';

const TEST_DB_NAME_PATTERN = /^[a-zA-Z0-9_]+$/;

function envBooleanSchema(defaultValue: boolean) {
  return z
    .enum(['true', '1', 'yes', 'false', '0', 'no'])
    .optional()
    .transform((val) => {
      if (val === undefined) {
        return defaultValue;
      }
      return val === 'true' || val === '1' || val === 'yes';
    });
}

const optionalEnvBooleanSchema = z
  .enum(['true', '1', 'yes', 'false', '0', 'no'])
  .optional()
  .transform((val) => {
    if (val === undefined) {
      return undefined;
    }
    return val === 'true' || val === '1' || val === 'yes';
  });

const rate = z.coerce.number().int().min(1).max(10000);
const aiConfigSchema = z.object({
  origin: z
    .url({ protocol: /^https$/ })
    .refine((value) => new URL(value).origin === value, 'Expected an HTTPS origin')
    .default('https://dashscope.aliyuncs.com'),
  apiKey: z.string().trim().min(1).optional(),
  flashModel: z.string().trim().min(1).optional(),
  proModel: z.string().trim().min(1).optional(),
  asrModel: z.string().trim().min(1).default('paraformer-v2'),
  rates: z.object({
    grant: z.coerce.number().int().min(0).max(100000000).default(300),
    days: rate.default(30),
    flash: rate.default(1),
    pro: rate.default(3),
    asr: rate.default(1),
  }),
});
export type AiConfig = z.infer<typeof aiConfigSchema>;

const ServerEnvSchema = z.object({
  CLIPOPO_SERVER_HOST: z.string().min(1).default('127.0.0.1'),
  CLIPOPO_SERVER_PORT: z.coerce.number().int().min(1).max(65535).default(8788),
  NODE_ENV: z.string().min(1).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  BLOB_STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  BLOB_LOCAL_DIR: z.string().min(1).default('./data/blobs'),
  CLIP_SITE_SPECS_DIR: z.string().min(1).optional(),
  CLIP_RULES_DIR: z.string().min(1).optional(),
  S3_ENDPOINT: z.string().min(1).optional(),
  S3_BUCKET: z.string().min(1).optional(),
  S3_REGION: z.string().min(1).default('auto'),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  S3_FORCE_PATH_STYLE: optionalEnvBooleanSchema,
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  TRUST_PROXY: envBooleanSchema(false),
  ALLOW_REGISTRATION: envBooleanSchema(true),
  REGISTRATION_INVITE_CODE: z.string().min(1).optional(),
  AUTO_RUN_MIGRATIONS: envBooleanSchema(false),
  DIAGNOSTICS_ADMIN_EMAILS: z.string().optional(),
  DIAGNOSTICS_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  DIAGNOSTICS_MAX_REPORTS: z.coerce.number().int().min(10).max(50_000).default(1000),
  DIAGNOSTICS_MAX_TOTAL_MB: z.coerce.number().int().min(10).max(10_240).default(500),
  COS_SECRET_ID: z.string().min(1).optional(),
  COS_SECRET_KEY: z.string().min(1).optional(),
  COS_BUCKET: z.string().min(1).optional(),
  COS_REGION: z.string().min(1).default('ap-shanghai'),
  COS_ENDPOINT: z.string().min(1).default('https://cos.ap-shanghai.myqcloud.com'),
  COS_RELEASE_PREFIX: z.string().min(1).default('releases/'),
  RELEASE_PRESIGN_EXPIRES_SEC: z.coerce.number().int().min(60).max(3600).default(900),
  EXPO_ACCESS_TOKEN: z.string().min(1).optional(),
  CLIP_RUNNER_TOKEN: z.string().min(16).optional(),
  BLOB_PRESIGN_EXPIRES_SEC: z.coerce.number().int().min(60).max(3600).default(300),
});

export type BlobStorageDriver = 'local' | 's3';

export interface ServerEnv {
  readonly ai: AiConfig;
  readonly host: string;
  readonly port: number;
  readonly nodeEnv: string;
  readonly databaseUrl: string;
  readonly jwtSecret: string;
  readonly blobStorageDriver: BlobStorageDriver;
  readonly blobLocalDir: string;
  readonly clipSiteSpecsDir: string | undefined;
  readonly s3Endpoint: string | undefined;
  readonly s3Bucket: string | undefined;
  readonly s3Region: string;
  readonly s3AccessKeyId: string | undefined;
  readonly s3SecretAccessKey: string | undefined;
  readonly s3ForcePathStyle: boolean | undefined;
  readonly corsAllowedOrigins: readonly string[];
  readonly trustProxy: boolean;
  readonly allowRegistration: boolean;
  readonly registrationInviteCode: string | undefined;
  readonly autoRunMigrations: boolean;
  readonly diagnosticsAdminEmails: readonly string[];
  readonly diagnosticsRetentionDays: number;
  readonly diagnosticsMaxReports: number;
  readonly diagnosticsMaxTotalMb: number;
  readonly cosSecretId: string | undefined;
  readonly cosSecretKey: string | undefined;
  readonly cosBucket: string | undefined;
  readonly cosRegion: string;
  readonly cosEndpoint: string;
  readonly cosReleasePrefix: string;
  readonly releasePresignExpiresSec: number;
  readonly expoAccessToken: string | undefined;
  readonly runnerToken: string | undefined;
  readonly blobPresignExpiresSec: number;
}

export interface SafeTestDatabaseInfo {
  readonly url: string;
  readonly dbName: string;
  readonly adminUrl: string;
  readonly host: string;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeLowerBoolean(value: string | undefined): string | undefined {
  return emptyToUndefined(value)?.toLowerCase();
}

export function loadDotEnvFiles(baseDir: string = import.meta.dirname): void {
  const candidates = [resolve(baseDir, '..', '.env'), resolve(baseDir, '..', '..', '..', '.env')];
  for (const filePath of candidates) {
    if (existsSync(filePath)) {
      loadEnvFile(filePath);
    }
  }
}

export function assertSafeTestDatabaseUrl(databaseUrl: string): SafeTestDatabaseInfo {
  const parsed = new URL(databaseUrl);
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));

  if (!TEST_DB_NAME_PATTERN.test(dbName) || !/test/i.test(dbName)) {
    throw new Error(
      `Refusing to use non-test database "${dbName}" for server integration tests; database name must match /^[a-zA-Z0-9_]+$/ and contain "test".`,
    );
  }

  const adminUrlObj = new URL(parsed.toString());
  adminUrlObj.pathname = '/postgres';

  return {
    url: databaseUrl,
    dbName,
    adminUrl: adminUrlObj.toString(),
    host: parsed.host,
  };
}

export function loadTestDatabaseUrl(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const url = emptyToUndefined(rawEnv['TEST_DATABASE_URL']) ?? DEFAULT_TEST_DATABASE_URL;
  assertSafeTestDatabaseUrl(url);
  return url;
}

export function loadServerEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): ServerEnv {
  const parsed = ServerEnvSchema.parse({
    CLIPOPO_SERVER_HOST: emptyToUndefined(rawEnv['CLIPOPO_SERVER_HOST']),
    CLIPOPO_SERVER_PORT:
      emptyToUndefined(rawEnv['CLIPOPO_SERVER_PORT']) ?? emptyToUndefined(rawEnv['PORT']),
    NODE_ENV: emptyToUndefined(rawEnv['NODE_ENV']),
    DATABASE_URL: emptyToUndefined(rawEnv['DATABASE_URL']),
    JWT_SECRET: emptyToUndefined(rawEnv['JWT_SECRET']),
    BLOB_STORAGE_DRIVER: emptyToUndefined(rawEnv['BLOB_STORAGE_DRIVER']),
    BLOB_LOCAL_DIR: emptyToUndefined(rawEnv['BLOB_LOCAL_DIR']),
    CLIP_SITE_SPECS_DIR: emptyToUndefined(rawEnv['CLIP_SITE_SPECS_DIR']),
    CLIP_RULES_DIR: emptyToUndefined(rawEnv['CLIP_RULES_DIR']),
    S3_ENDPOINT: emptyToUndefined(rawEnv['S3_ENDPOINT']),
    S3_BUCKET: emptyToUndefined(rawEnv['S3_BUCKET']),
    S3_REGION: emptyToUndefined(rawEnv['S3_REGION']),
    S3_ACCESS_KEY_ID: emptyToUndefined(rawEnv['S3_ACCESS_KEY_ID']),
    S3_SECRET_ACCESS_KEY: emptyToUndefined(rawEnv['S3_SECRET_ACCESS_KEY']),
    S3_FORCE_PATH_STYLE: normalizeLowerBoolean(rawEnv['S3_FORCE_PATH_STYLE']),
    CORS_ALLOWED_ORIGINS: emptyToUndefined(rawEnv['CORS_ALLOWED_ORIGINS']),
    TRUST_PROXY: normalizeLowerBoolean(rawEnv['TRUST_PROXY']),
    ALLOW_REGISTRATION: normalizeLowerBoolean(rawEnv['ALLOW_REGISTRATION']),
    REGISTRATION_INVITE_CODE: emptyToUndefined(rawEnv['REGISTRATION_INVITE_CODE']),
    AUTO_RUN_MIGRATIONS: normalizeLowerBoolean(rawEnv['AUTO_RUN_MIGRATIONS']),
    DIAGNOSTICS_ADMIN_EMAILS: emptyToUndefined(rawEnv['DIAGNOSTICS_ADMIN_EMAILS']),
    DIAGNOSTICS_RETENTION_DAYS: emptyToUndefined(rawEnv['DIAGNOSTICS_RETENTION_DAYS']),
    DIAGNOSTICS_MAX_REPORTS: emptyToUndefined(rawEnv['DIAGNOSTICS_MAX_REPORTS']),
    DIAGNOSTICS_MAX_TOTAL_MB: emptyToUndefined(rawEnv['DIAGNOSTICS_MAX_TOTAL_MB']),
    COS_SECRET_ID: emptyToUndefined(rawEnv['COS_SECRET_ID']),
    COS_SECRET_KEY: emptyToUndefined(rawEnv['COS_SECRET_KEY']),
    COS_BUCKET: emptyToUndefined(rawEnv['COS_BUCKET']),
    COS_REGION: emptyToUndefined(rawEnv['COS_REGION']),
    COS_ENDPOINT: emptyToUndefined(rawEnv['COS_ENDPOINT']),
    COS_RELEASE_PREFIX: emptyToUndefined(rawEnv['COS_RELEASE_PREFIX']),
    RELEASE_PRESIGN_EXPIRES_SEC: emptyToUndefined(rawEnv['RELEASE_PRESIGN_EXPIRES_SEC']),
    EXPO_ACCESS_TOKEN: emptyToUndefined(rawEnv['EXPO_ACCESS_TOKEN']),
    CLIP_RUNNER_TOKEN: emptyToUndefined(rawEnv['CLIP_RUNNER_TOKEN']),
    BLOB_PRESIGN_EXPIRES_SEC: emptyToUndefined(rawEnv['BLOB_PRESIGN_EXPIRES_SEC']),
  });

  const corsAllowedOrigins = parsed.CORS_ALLOWED_ORIGINS
    ? parsed.CORS_ALLOWED_ORIGINS.split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : [];

  const diagnosticsAdminEmails = parsed.DIAGNOSTICS_ADMIN_EMAILS
    ? parsed.DIAGNOSTICS_ADMIN_EMAILS.split(',')
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.length > 0)
    : [];

  return {
    ai: aiConfigSchema.parse({
      origin: emptyToUndefined(rawEnv['DASHSCOPE_ORIGIN']),
      apiKey: emptyToUndefined(rawEnv['DASHSCOPE_API_KEY']),
      flashModel: emptyToUndefined(rawEnv['AI_FLASH_MODEL']),
      proModel: emptyToUndefined(rawEnv['AI_PRO_MODEL']),
      asrModel: emptyToUndefined(rawEnv['AI_ASR_MODEL']),
      rates: {
        grant: emptyToUndefined(rawEnv['CREDIT_TRIAL_GRANT']),
        days: emptyToUndefined(rawEnv['CREDIT_TRIAL_DAYS']),
        flash: emptyToUndefined(rawEnv['CREDIT_FLASH_PER_1K']),
        pro: emptyToUndefined(rawEnv['CREDIT_PRO_PER_1K']),
        asr: emptyToUndefined(rawEnv['CREDIT_ASR_PER_MIB']),
      },
    }),
    host: parsed.CLIPOPO_SERVER_HOST,
    port: parsed.CLIPOPO_SERVER_PORT,
    nodeEnv: parsed.NODE_ENV,
    databaseUrl: parsed.DATABASE_URL,
    jwtSecret: parsed.JWT_SECRET,
    blobStorageDriver: parsed.BLOB_STORAGE_DRIVER,
    blobLocalDir: parsed.BLOB_LOCAL_DIR,
    clipSiteSpecsDir: parsed.CLIP_SITE_SPECS_DIR ?? parsed.CLIP_RULES_DIR,
    s3Endpoint: parsed.S3_ENDPOINT,
    s3Bucket: parsed.S3_BUCKET,
    s3Region: parsed.S3_REGION,
    s3AccessKeyId: parsed.S3_ACCESS_KEY_ID,
    s3SecretAccessKey: parsed.S3_SECRET_ACCESS_KEY,
    s3ForcePathStyle: parsed.S3_FORCE_PATH_STYLE,
    corsAllowedOrigins,
    trustProxy: parsed.TRUST_PROXY,
    allowRegistration: parsed.ALLOW_REGISTRATION,
    registrationInviteCode: parsed.REGISTRATION_INVITE_CODE,
    autoRunMigrations: parsed.AUTO_RUN_MIGRATIONS,
    diagnosticsAdminEmails,
    diagnosticsRetentionDays: parsed.DIAGNOSTICS_RETENTION_DAYS,
    diagnosticsMaxReports: parsed.DIAGNOSTICS_MAX_REPORTS,
    diagnosticsMaxTotalMb: parsed.DIAGNOSTICS_MAX_TOTAL_MB,
    cosSecretId: parsed.COS_SECRET_ID,
    cosSecretKey: parsed.COS_SECRET_KEY,
    cosBucket: parsed.COS_BUCKET,
    cosRegion: parsed.COS_REGION,
    cosEndpoint: parsed.COS_ENDPOINT,
    cosReleasePrefix: parsed.COS_RELEASE_PREFIX,
    releasePresignExpiresSec: parsed.RELEASE_PRESIGN_EXPIRES_SEC,
    expoAccessToken: parsed.EXPO_ACCESS_TOKEN,
    runnerToken: parsed.CLIP_RUNNER_TOKEN,
    blobPresignExpiresSec: parsed.BLOB_PRESIGN_EXPIRES_SEC,
  };
}
