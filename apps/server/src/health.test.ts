import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { throwAppError } from '@clipopo/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  assertSafeTestDatabaseUrl,
  DEFAULT_TEST_DATABASE_URL,
  loadDotEnvFiles,
  loadServerEnv,
  loadTestDatabaseUrl,
} from './env.js';
import { getServerHealth } from './health.js';
import { createServerApp } from './http.js';

function createNoopLogger(): LoggerPort {
  const noop = (): void => {};
  return {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => createNoopLogger(),
  };
}

describe('@clipopo/server', () => {
  it('returns server health status via core builder', () => {
    const health = getServerHealth({
      nowIso: () => '2026-12-07T00:00:00.000Z',
      nowMs: () => 1796601600000,
    });

    expect(health.status).toBe('ok');
    expect(health.platform).toBe('server');
  });

  it('requires DATABASE_URL and JWT_SECRET and parses server env defaults and overrides with Zod', () => {
    expect(() => loadServerEnv({})).toThrow();
    expect(() => loadServerEnv({ DATABASE_URL: '' })).toThrow();
    expect(() =>
      loadServerEnv({
        DATABASE_URL: 'postgres://clipopo:clipopo_dev@127.0.0.1:5432/clipopo',
      }),
    ).toThrow();
    expect(() =>
      loadServerEnv({
        DATABASE_URL: 'postgres://clipopo:clipopo_dev@127.0.0.1:5432/clipopo',
        JWT_SECRET: '',
      }),
    ).toThrow();
    expect(() =>
      loadServerEnv({
        DATABASE_URL: 'postgres://clipopo:clipopo_dev@127.0.0.1:5432/clipopo',
        JWT_SECRET: 'too-short',
      }),
    ).toThrow();

    const serviceDefaults = {
      ai: {
        origin: 'https://dashscope.aliyuncs.com',
        apiKey: undefined,
        flashModel: undefined,
        proModel: undefined,
        asrModel: 'paraformer-v2',
        rates: { grant: 300, days: 30, flash: 1, pro: 3, asr: 1 },
      },
      expoAccessToken: undefined,
      cosSecretId: undefined,
      cosSecretKey: undefined,
      cosBucket: undefined,
      cosRegion: 'ap-shanghai',
      cosEndpoint: 'https://cos.ap-shanghai.myqcloud.com',
      cosReleasePrefix: 'releases/',
      releasePresignExpiresSec: 900,
      runnerToken: undefined,
      blobPresignExpiresSec: 300,
    };

    const defaults = {
      host: '127.0.0.1',
      port: 8788,
      nodeEnv: 'development',
      databaseUrl: 'postgres://clipopo:clipopo_dev@127.0.0.1:5432/clipopo',
      jwtSecret: 'super-secret-jwt-token-value',
      blobStorageDriver: 'local',
      blobLocalDir: './data/blobs',
      clipSiteSpecsDir: undefined,
      s3Endpoint: undefined,
      s3Bucket: undefined,
      s3Region: 'auto',
      s3AccessKeyId: undefined,
      s3SecretAccessKey: undefined,
      s3ForcePathStyle: undefined,
      corsAllowedOrigins: [],
      trustProxy: false,
      allowRegistration: true,
      registrationInviteCode: undefined,
      autoRunMigrations: false,
      diagnosticsAdminEmails: [],
      diagnosticsRetentionDays: 30,
      diagnosticsMaxReports: 1000,
      diagnosticsMaxTotalMb: 500,
      ...serviceDefaults,
    };

    expect(
      loadServerEnv({
        DATABASE_URL: 'postgres://clipopo:clipopo_dev@127.0.0.1:5432/clipopo',
        JWT_SECRET: 'super-secret-jwt-token-value',
      }),
    ).toEqual(defaults);

    expect(
      loadServerEnv({
        CLIPOPO_SERVER_HOST: '',
        DASHSCOPE_API_KEY: '',
        AI_FLASH_MODEL: '',
        AI_PRO_MODEL: '',
        CREDIT_ASR_PER_MIB: '',
        CLIPOPO_SERVER_PORT: '',
        PORT: '',
        NODE_ENV: '',
        DATABASE_URL: 'postgres://clipopo:clipopo_dev@127.0.0.1:5432/clipopo',
        JWT_SECRET: 'super-secret-jwt-token-value',
        BLOB_STORAGE_DRIVER: '',
        BLOB_LOCAL_DIR: '',
        CLIP_SITE_SPECS_DIR: '',
        S3_ENDPOINT: '',
        S3_BUCKET: '',
        S3_REGION: '',
        S3_ACCESS_KEY_ID: '',
        S3_SECRET_ACCESS_KEY: '',
        S3_FORCE_PATH_STYLE: '',
        CORS_ALLOWED_ORIGINS: '',
        TRUST_PROXY: '',
        ALLOW_REGISTRATION: '',
        REGISTRATION_INVITE_CODE: '',
        AUTO_RUN_MIGRATIONS: '',
        COS_SECRET_ID: '',
        COS_SECRET_KEY: '',
        COS_BUCKET: '',
        COS_REGION: '',
        COS_ENDPOINT: '',
        COS_RELEASE_PREFIX: '',
        RELEASE_PRESIGN_EXPIRES_SEC: '',
      }),
    ).toEqual(defaults);

    expect(
      loadServerEnv({
        CLIPOPO_SERVER_HOST: '0.0.0.0',
        PORT: '9000',
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://clipopo:pass@db:5432/clipopo',
        JWT_SECRET: 'super-secret-jwt-token-value',
        BLOB_STORAGE_DRIVER: 's3',
        BLOB_LOCAL_DIR: '/var/clipopo/blobs',
        CLIP_SITE_SPECS_DIR: '/etc/clipopo/rules',
        S3_ENDPOINT: 'https://r2.example.com',
        S3_BUCKET: 'clipopo-prod',
        S3_REGION: 'us-east-1',
        S3_ACCESS_KEY_ID: 'key-id',
        S3_SECRET_ACCESS_KEY: 'secret-key',
        S3_FORCE_PATH_STYLE: 'false',
        CORS_ALLOWED_ORIGINS: 'https://app.clipopo.com, https://web.clipopo.com',
        TRUST_PROXY: '1',
        ALLOW_REGISTRATION: 'false',
        REGISTRATION_INVITE_CODE: 'invite-99',
        AUTO_RUN_MIGRATIONS: 'yes',
        DIAGNOSTICS_ADMIN_EMAILS: 'Admin@Clipopo.com, ops@clipopo.com',
        DIAGNOSTICS_RETENTION_DAYS: '14',
        DIAGNOSTICS_MAX_REPORTS: '500',
        DIAGNOSTICS_MAX_TOTAL_MB: '250',
      }),
    ).toEqual({
      host: '0.0.0.0',
      port: 9000,
      nodeEnv: 'production',
      databaseUrl: 'postgres://clipopo:pass@db:5432/clipopo',
      jwtSecret: 'super-secret-jwt-token-value',
      blobStorageDriver: 's3',
      blobLocalDir: '/var/clipopo/blobs',
      clipSiteSpecsDir: '/etc/clipopo/rules',
      s3Endpoint: 'https://r2.example.com',
      s3Bucket: 'clipopo-prod',
      s3Region: 'us-east-1',
      s3AccessKeyId: 'key-id',
      s3SecretAccessKey: 'secret-key',
      s3ForcePathStyle: false,
      corsAllowedOrigins: ['https://app.clipopo.com', 'https://web.clipopo.com'],
      trustProxy: true,
      allowRegistration: false,
      registrationInviteCode: 'invite-99',
      autoRunMigrations: true,
      diagnosticsAdminEmails: ['admin@clipopo.com', 'ops@clipopo.com'],
      diagnosticsRetentionDays: 14,
      diagnosticsMaxReports: 500,
      diagnosticsMaxTotalMb: 250,
      ...serviceDefaults,
    });

    expect(() =>
      loadServerEnv({
        DATABASE_URL: 'postgres://clipopo:clipopo_dev@127.0.0.1:5432/clipopo',
        JWT_SECRET: 'super-secret-jwt-token-value',
        TRUST_PROXY: 'maybe',
      }),
    ).toThrow();
  });

  it('validates isolated test database URLs and tolerates missing .env directories', () => {
    expect(loadTestDatabaseUrl({})).toBe(DEFAULT_TEST_DATABASE_URL);
    expect(
      loadTestDatabaseUrl({
        TEST_DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/my_test_db',
      }),
    ).toBe('postgres://u:p@127.0.0.1:5432/my_test_db');

    expect(assertSafeTestDatabaseUrl('postgres://u:p@127.0.0.1:5432/clipopo_test')).toEqual({
      url: 'postgres://u:p@127.0.0.1:5432/clipopo_test',
      dbName: 'clipopo_test',
      adminUrl: 'postgres://u:p@127.0.0.1:5432/postgres',
      host: '127.0.0.1:5432',
    });

    expect(() =>
      loadTestDatabaseUrl({
        TEST_DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/clipopo',
      }),
    ).toThrow(/non-test database/);
    expect(() =>
      assertSafeTestDatabaseUrl('postgres://u:p@127.0.0.1:5432/clipopo-test-bad'),
    ).toThrow(/non-test database/);

    expect(() => loadDotEnvFiles(join(tmpdir(), 'clipopo-missing-env-dir'))).not.toThrow();
  });

  it('ignores development files when the server runs in production', ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), 'server-env-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    vi.stubEnv('NODE_ENV', 'production');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    // Opening this directory as a dotenv file would fail.
    mkdirSync(join(root, '.env'));
    expect(() => loadDotEnvFiles(join(root, 'src'))).not.toThrow();
  });

  it('returns unified envelope with echoed x-trace-id on /health and 404', async () => {
    const app = createServerApp(createNoopLogger());

    const okRes = await app.request('/health', {
      headers: { 'x-trace-id': 'trace_01.ab-CD' },
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('x-trace-id')).toBe('trace_01.ab-CD');
    const okBody = (await okRes.json()) as Record<string, unknown>;
    expect(okBody['ok']).toBe(true);
    expect(okBody['traceId']).toBe('trace_01.ab-CD');

    const invalidTraceRes = await app.request('/health', {
      headers: { 'x-trace-id': 'bad trace/id\r\n' },
    });
    expect(invalidTraceRes.status).toBe(200);
    const generatedTrace = invalidTraceRes.headers.get('x-trace-id');
    expect(generatedTrace).not.toBe('bad trace/id\r\n');
    expect(generatedTrace).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const errRes = await app.request('/missing');
    expect(errRes.status).toBe(404);
    expect(typeof errRes.headers.get('x-trace-id')).toBe('string');
    const errBody = (await errRes.json()) as Record<string, unknown>;
    expect(errBody['ok']).toBe(false);
    expect(errBody['traceId']).toBe(errRes.headers.get('x-trace-id'));
    expect(errBody['error']).toEqual({
      code: 'NOT_FOUND',
      message: 'Route not found',
      retryable: false,
    });
  });

  it('formats unexpected errors and AppError instances through onError', async () => {
    const app = createServerApp(createNoopLogger());
    app.get('/boom-domain', () => {
      throwAppError('INVALID_INPUT', 'Bad payload', { retryable: false });
    });
    app.get('/boom-unknown', () => {
      throw new Error('sensitive internal detail');
    });

    const domainRes = await app.request('/boom-domain', {
      headers: { 'x-trace-id': 'trace-domain-1' },
    });
    expect(domainRes.status).toBe(400);
    expect(domainRes.headers.get('x-trace-id')).toBe('trace-domain-1');
    expect(await domainRes.json()).toEqual({
      ok: false,
      traceId: 'trace-domain-1',
      error: {
        code: 'INVALID_INPUT',
        message: 'Bad payload',
        retryable: false,
      },
    });

    const unknownRes = await app.request('/boom-unknown', {
      headers: { 'x-trace-id': 'trace-unknown-1' },
    });
    expect(unknownRes.status).toBe(500);
    expect(unknownRes.headers.get('x-trace-id')).toBe('trace-unknown-1');
    expect(await unknownRes.json()).toEqual({
      ok: false,
      traceId: 'trace-unknown-1',
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal error',
        retryable: false,
      },
    });
  });

  it('reports /ready 200 when database ping passes and 503 when database is unavailable', async () => {
    let healthy = true;
    const app = createServerApp(createNoopLogger(), {
      jwtSecret: 'ready-probe-secret-at-least-16',
      repos: {
        auth: {} as never,
        documents: {} as never,
        blobs: {} as never,
        clipJobs: {} as never,
        mobilePush: {} as never,
        diagnostics: {} as never,
      },
      blobStorage: {} as never,
      siteSpecRegistry: { getSpecs: () => [], getVersion: () => 'v1', close: () => {} } as never,
      checkDatabaseReady: () => Promise.resolve(healthy),
    });

    const okRes = await app.request('/ready', { headers: { 'x-trace-id': 'ready-ok-1' } });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('x-trace-id')).toBe('ready-ok-1');
    const okJson = (await okRes.json()) as {
      ok: boolean;
      value?: { status: string; database: string };
    };
    expect(okJson.ok).toBe(true);
    expect(okJson.value?.status).toBe('ready');
    expect(okJson.value?.database).toBe('ok');

    healthy = false;
    const failRes = await app.request('/ready', { headers: { 'x-trace-id': 'ready-fail-1' } });
    expect(failRes.status).toBe(503);
    expect(failRes.headers.get('x-trace-id')).toBe('ready-fail-1');
    expect(await failRes.json()).toEqual({
      ok: false,
      traceId: 'ready-fail-1',
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Database unavailable',
        retryable: true,
      },
    });
  });
});
