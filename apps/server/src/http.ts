import { randomUUID } from 'node:crypto';
import type { CloudBlobStoragePort, LoggerPort } from '@clipopo/core';
import {
  createAppError,
  httpStatusForErrorCode,
  isAppError,
  toPublicAppError,
  type ResultEnvelope,
} from '@clipopo/shared';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { JobAiGateway } from './ai/gateway.js';
import { createAuthMiddleware } from './auth/middleware.js';
import type { SiteSpecRegistry } from './clip/site-spec-registry.js';
import { createCorsMiddleware, type ServerCorsConfig } from './cors.js';
import { getServerHealth } from './health.js';
import type { ServerRepositories } from './repositories/types.js';
import { createAuthRoutes, type AuthRateLimitConfig } from './routes/auth.js';
import { createBlobRoutes } from './routes/blobs.js';
import { createClipRoutes } from './routes/clip.js';
import { createRunnerJobRoutes, createUserClipJobRoutes } from './routes/clip-jobs.js';
import { createDeviceRoutes } from './routes/devices.js';
import { createDiagnosticsRoutes, type DiagnosticsRateLimitConfig } from './routes/diagnostics.js';
import { createReleaseRoutes, type ReleasesRateLimitConfig } from './routes/releases.js';
import { createSyncRoutes } from './routes/sync.js';
import { resolveJobSchedulerConfig, type JobSchedulerConfig } from './jobs/runner-scheduler.js';
import type { BlobS3PresignConfig } from './storage/blob-download-token.js';
import type { ReleaseStore } from './releases/cos-release-store.js';
import {
  createDiagnosticsJanitor,
  type DiagnosticsJanitor,
} from './diagnostics/diagnostics-janitor.js';

const TRACE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export interface AuthUserContext {
  readonly userId: string;
  readonly email: string;
  readonly deviceId: string;
  readonly expiresAt: Date;
}

export interface ServerAppVariables {
  traceId: string;
  reqLogger: LoggerPort;
  authUser?: AuthUserContext;
}

export interface ServerDiagnosticsConfig {
  readonly adminEmails?: readonly string[];
  readonly retentionDays?: number;
  readonly maxReports?: number;
  readonly maxTotalBytes?: number;
  readonly rateLimit?: DiagnosticsRateLimitConfig;
  readonly janitor?: DiagnosticsJanitor;
}

export interface ServerAppDeps {
  readonly ai?: JobAiGateway;
  readonly jwtSecret: string;
  readonly repos: ServerRepositories;
  readonly blobStorage: CloudBlobStoragePort;
  readonly siteSpecRegistry: SiteSpecRegistry;
  readonly authRateLimit?: AuthRateLimitConfig;
  readonly cors?: ServerCorsConfig;
  readonly checkDatabaseReady?: () => Promise<boolean>;
  readonly trustProxy?: boolean;
  readonly allowRegistration?: boolean;
  readonly registrationInviteCode?: string;
  readonly diagnostics?: ServerDiagnosticsConfig;
  readonly releaseStore?: ReleaseStore;
  readonly releasesRateLimit?: ReleasesRateLimitConfig;
  readonly runnerToken?: string;
  readonly clock?: () => Date;
  readonly jobSchedulerConfig?: Partial<JobSchedulerConfig>;
  readonly blobPresignExpiresSec?: number;
  readonly s3PresignConfig?: BlobS3PresignConfig;
}

export type ServerApp = Hono<{ Variables: ServerAppVariables }>;

function resolveTraceId(rawHeader: string | undefined): string {
  if (typeof rawHeader === 'string') {
    const trimmed = rawHeader.trim();
    if (TRACE_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

function toContentfulStatus(status: number): ContentfulStatusCode {
  switch (status) {
    case 400:
    case 401:
    case 403:
    case 404:
    case 409:
    case 429:
    case 500:
    case 503:
      return status;
    default:
      return 500;
  }
}

export function createServerApp(logger: LoggerPort, deps?: ServerAppDeps): ServerApp {
  const app: ServerApp = new Hono<{ Variables: ServerAppVariables }>();

  app.use('*', async (c, next) => {
    const traceId = resolveTraceId(c.req.header('x-trace-id'));
    const startedAt = Date.now();
    const reqLogger = logger.child({
      traceId,
      method: c.req.method,
      url: c.req.path,
    });

    c.set('traceId', traceId);
    c.set('reqLogger', reqLogger);

    await next();

    c.header('x-trace-id', traceId);
    if (!c.error) {
      reqLogger.info('http request completed', {
        status: c.res.status,
        durationMs: Date.now() - startedAt,
      });
    }
  });

  app.use('*', createCorsMiddleware(deps?.cors));

  app.get('/health', (c) => {
    const traceId = c.get('traceId');
    const health = getServerHealth();
    const payload: ResultEnvelope<typeof health> = {
      ok: true,
      traceId,
      value: health,
    };
    return c.json(payload, 200, { 'x-trace-id': traceId });
  });

  app.get('/ready', async (c) => {
    const traceId = c.get('traceId');
    const dbReady = deps?.checkDatabaseReady ? await deps.checkDatabaseReady() : true;
    if (!dbReady) {
      const dbError = createAppError('INTERNAL_ERROR', 'Database unavailable', { retryable: true });
      const payload: ResultEnvelope<never> = {
        ok: false,
        traceId,
        error: toPublicAppError(dbError),
      };
      return c.json(payload, 503, { 'x-trace-id': traceId });
    }
    const payload: ResultEnvelope<{
      readonly status: 'ready';
      readonly database: 'ok';
      readonly checkedAt: string;
    }> = {
      ok: true,
      traceId,
      value: {
        status: 'ready',
        database: 'ok',
        checkedAt: new Date().toISOString(),
      },
    };
    return c.json(payload, 200, { 'x-trace-id': traceId });
  });

  if (deps) {
    const clock = deps.clock ?? (() => new Date());
    const schedulerConfig = resolveJobSchedulerConfig(deps.jobSchedulerConfig);
    const authMiddleware = createAuthMiddleware(deps.jwtSecret, (userId, deviceId) =>
      deps.repos.auth.isDeviceActive(userId, deviceId),
    );
    app.route(
      '/v1/auth',
      createAuthRoutes({
        authRepo: deps.repos.auth,
        jwtSecret: deps.jwtSecret,
        authMiddleware,
        rateLimit: deps.authRateLimit,
        trustProxy: deps.trustProxy,
        allowRegistration: deps.allowRegistration,
        registrationInviteCode: deps.registrationInviteCode,
        clock,
      }),
    );
    app.route(
      '/v1/devices',
      createDeviceRoutes({
        mobilePush: deps.repos.mobilePush,
        authRepo: deps.repos.auth,
        authMiddleware,
        onlineTtlMs: schedulerConfig.deviceOnlineTtlMs,
        clock,
      }),
    );
    app.route(
      '/v1/clip-jobs',
      createUserClipJobRoutes({
        ai: deps.ai,
        clipJobRepo: deps.repos.clipJobs,
        authMiddleware,
        schedulerConfig,
        clock,
      }),
    );
    app.route(
      '/v1/runner/jobs',
      createRunnerJobRoutes({
        jwtSecret: deps.jwtSecret,
        runnerToken: deps.runnerToken,
        authRepo: deps.repos.auth,
        clipJobRepo: deps.repos.clipJobs,
        blobRepo: deps.repos.blobs,
        blobStorage: deps.blobStorage,
        siteSpecRegistry: deps.siteSpecRegistry,
        schedulerConfig,
        clock,
      }),
    );
    app.route(
      '/v1',
      createClipRoutes({
        siteSpecRegistry: deps.siteSpecRegistry,
        authMiddleware,
      }),
    );
    app.route(
      '/v1/blobs',
      createBlobRoutes({
        blobRepo: deps.repos.blobs,
        blobStorage: deps.blobStorage,
        authMiddleware,
        jwtSecret: deps.jwtSecret,
        presignExpiresSec: deps.blobPresignExpiresSec,
        s3Presign: deps.s3PresignConfig,
        clock,
      }),
    );
    app.route(
      '/v1/sync',
      createSyncRoutes({
        authRepo: deps.repos.auth,
        docRepo: deps.repos.documents,
        authMiddleware,
        clock,
      }),
    );
    const diagJanitor =
      deps.diagnostics?.janitor ??
      createDiagnosticsJanitor({
        repo: deps.repos.diagnostics,
        blobStorage: deps.blobStorage,
        logger,
        config: {
          retentionDays: deps.diagnostics?.retentionDays ?? 30,
          maxReports: deps.diagnostics?.maxReports ?? 1000,
          maxTotalBytes: deps.diagnostics?.maxTotalBytes ?? 500 * 1024 * 1024,
        },
      });
    app.route(
      '/v1/diagnostics',
      createDiagnosticsRoutes({
        repo: deps.repos.diagnostics,
        blobStorage: deps.blobStorage,
        authMiddleware,
        adminEmails: deps.diagnostics?.adminEmails ?? [],
        janitor: diagJanitor,
        rateLimit: deps.diagnostics?.rateLimit,
      }),
    );
    app.route(
      '/v1/releases',
      createReleaseRoutes({
        releaseStore: deps.releaseStore,
        trustProxy: deps.trustProxy,
        rateLimit: deps.releasesRateLimit,
      }),
    );
  }

  app.notFound((c) => {
    const traceId = c.get('traceId') ?? resolveTraceId(c.req.header('x-trace-id'));
    const reqLogger =
      c.get('reqLogger') ??
      logger.child({
        traceId,
        method: c.req.method,
        url: c.req.path,
      });
    const notFound = createAppError('NOT_FOUND', 'Route not found', { retryable: false });
    reqLogger.warn('http route not found', { status: 404 });
    const payload: ResultEnvelope<never> = {
      ok: false,
      traceId,
      error: toPublicAppError(notFound),
    };
    return c.json(payload, 404, { 'x-trace-id': traceId });
  });

  app.onError((error, c) => {
    const traceId = c.get('traceId') ?? resolveTraceId(c.req.header('x-trace-id'));
    const reqLogger =
      c.get('reqLogger') ??
      logger.child({
        traceId,
        method: c.req.method,
        url: c.req.path,
      });
    const publicError = toPublicAppError(error);
    const status = toContentfulStatus(httpStatusForErrorCode(publicError.code));

    if (isAppError(error)) {
      reqLogger.warn('http request failed with domain error', {
        status,
        code: error.code,
        cause: error.cause,
      });
    } else {
      reqLogger.error('http request failed unexpectedly', {
        status,
        error,
      });
    }

    const payload: ResultEnvelope<never> = {
      ok: false,
      traceId,
      error: publicError,
    };
    return c.json(payload, status, { 'x-trace-id': traceId });
  });

  return app;
}
