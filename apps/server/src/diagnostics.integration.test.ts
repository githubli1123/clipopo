import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { LoggerPort } from '@clipopo/core';
import {
  buildDiagnosticFingerprint,
  type AuthSessionResponse,
  type ClipTraceRecord,
  type CloudDiagnosticReportDetail,
  type CloudDiagnosticReportListResponse,
  type DiagnosticReportUploadRequest,
  type DiagnosticReportUploadResponse,
  type ResultEnvelope,
} from '@clipopo/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSiteSpecRegistry } from './clip/site-spec-registry.js';
import { createPgDb, type PgDbConnection } from './db/client.js';
import { createDiagnosticsJanitor } from './diagnostics/diagnostics-janitor.js';
import { loadDotEnvFiles, loadTestDatabaseUrl } from './env.js';
import { createServerApp, type ServerApp } from './http.js';
import { createPgRepositories } from './repositories/pg-repositories.js';
import { LocalCloudBlobStorage } from './storage/local-blob-storage.js';
import { resetTestDatabase } from './test/test-db.js';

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

const tempDirs: string[] = [];
let pgConn: PgDbConnection;

beforeAll(() => {
  loadDotEnvFiles();
  pgConn = createPgDb(loadTestDatabaseUrl());
});

beforeEach(async () => {
  await resetTestDatabase(pgConn.db);
});

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

afterAll(async () => {
  await pgConn.close();
});

async function registerUser(
  app: ServerApp,
  email: string,
): Promise<{ readonly token: string; readonly userId: string }> {
  const res = await app.request('/v1/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email,
      password: 'password-123456',
      deviceName: 'test-device',
      platform: 'desktop_win',
    }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as ResultEnvelope<AuthSessionResponse>;
  expect(body.ok).toBe(true);
  if (!body.ok) throw new Error('register failed');
  return { token: body.value.accessToken, userId: body.value.user.id };
}

function buildSampleUpload(
  overrides?: Partial<DiagnosticReportUploadRequest> & { readonly html?: string },
): { readonly payload: DiagnosticReportUploadRequest; readonly bundleHash: string } {
  const domain = overrides?.domain ?? 'mp.weixin.qq.com';
  const failedStage = overrides?.failedStage ?? 'archiving';
  const errorCode = overrides?.errorCode ?? 'DEGRADED_MEDIA_FAILED';
  const fingerprint =
    overrides?.fingerprint ??
    buildDiagnosticFingerprint({
      taskKind: 'article_clip',
      domain,
      failedStage,
      errorCode,
      clipRule: 'weixin',
    });
  const trace: ClipTraceRecord = {
    traceId: randomUUID(),
    taskId: 'task-1',
    documentId: 'doc-1',
    taskKind: 'article_clip',
    outcome: overrides?.outcome ?? 'degraded',
    syncPolicyEffective: 'cloud_sync',
    domain,
    inputUrl: `https://${domain}/s/abc?token=secret`,
    finalUrl: `https://${domain}/s/abc`,
    startedAt: '2026-12-23T08:00:00.000Z',
    finishedAt: '2026-12-23T08:00:02.000Z',
    totalDurationMs: 2000,
    failedStage,
    errorCode,
    errorMessage: '2 张媒体归档失败',
    degradedReasons: ['MEDIA_ARCHIVE_FAILED'],
    clipRule: 'weixin',
    cleanSource: 'local',
    wordCount: 800,
    mediaSummary: { total: 4, local: 2, failed: 2, remoteOnly: 0 },
    mediaFailures: [
      {
        url: 'https://mmbiz.qpic.cn/img1.jpg',
        kind: 'image',
        reason: 'http_error',
        httpStatus: 403,
        attempts: 2,
      },
    ],
    steps: [
      {
        stage: 'loading',
        step: 'proxy_load',
        status: 'ok',
        startedAt: '2026-12-23T08:00:00.000Z',
        durationMs: 420,
      },
    ],
    hasHtmlSnapshot: true,
    hasScreenshot: true,
    fingerprint,
  };
  const bundleBytes = gzipSync(
    Buffer.from(
      JSON.stringify({
        html: overrides?.html ?? '<html><body><p>Sample failure page</p></body></html>',
        screenshotJpegBase64: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'),
      }),
      'utf8',
    ),
  );
  const bundleHash = createHash('sha256').update(bundleBytes).digest('hex');

  const payload: DiagnosticReportUploadRequest = {
    clientReportId: overrides?.clientReportId ?? randomUUID(),
    fingerprint,
    taskKind: overrides?.taskKind ?? 'article_clip',
    outcome: overrides?.outcome ?? 'degraded',
    domain,
    sanitizedUrl: overrides?.sanitizedUrl ?? `https://${domain}/s/abc?token=should_be_scrubbed`,
    failedStage,
    errorCode,
    errorMessage: overrides?.errorMessage ?? '2 张媒体归档失败',
    degradedReasons: overrides?.degradedReasons ?? ['MEDIA_ARCHIVE_FAILED'],
    clipRule: 'weixin',
    platform: 'desktop_win',
    appVersion: '0.1.0',
    occurredAt: overrides?.occurredAt ?? new Date().toISOString(),
    trace,
    bundleGzipBase64: bundleBytes.toString('base64'),
    bundleSha256: bundleHash,
  };

  return { payload, bundleHash };
}

describe('server diagnostics failure collection', () => {
  it('uploads report with gzip bundle, folds 24h duplicate fingerprint, enforces admin auth, and prunes orphaned blobs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'clipopo-diag-srv-'));
    tempDirs.push(dir);
    const blobStorage = new LocalCloudBlobStorage(dir);
    const repos = createPgRepositories(pgConn.db);
    const logger = createNoopLogger();
    const siteSpecRegistry = await createSiteSpecRegistry(logger);
    const janitor = createDiagnosticsJanitor({
      repo: repos.diagnostics,
      blobStorage,
      logger,
      config: { retentionDays: 30, maxReports: 1, maxTotalBytes: 1024 * 1024 },
    });

    const app = createServerApp(logger, {
      jwtSecret: 'diagnostics-integration-test-secret-32chars',
      repos,
      blobStorage,
      siteSpecRegistry,
      diagnostics: {
        adminEmails: ['admin@clipopo.dev'],
        janitor,
        rateLimit: { windowMs: 60_000, maxRequests: 10 },
      },
    });

    const user = await registerUser(app, 'user@clipopo.dev');
    const admin = await registerUser(app, 'admin@clipopo.dev');

    // 1. User uploads first failure report
    const first = buildSampleUpload();
    const uploadRes1 = await app.request('/v1/diagnostics/reports', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify(first.payload),
    });
    expect(uploadRes1.status).toBe(201);
    const uploadBody1 = (await uploadRes1.json()) as ResultEnvelope<DiagnosticReportUploadResponse>;
    expect(uploadBody1.ok).toBe(true);
    if (!uploadBody1.ok) throw new Error('upload 1 failed');
    expect(uploadBody1.value.deduplicated).toBe(false);
    expect(uploadBody1.value.occurrenceCount).toBe(1);

    // 2. Duplicate fingerprint within 24h folds into existing row (no duplicate row)
    const second = buildSampleUpload({
      fingerprint: first.payload.fingerprint,
      clientReportId: randomUUID(),
    });
    const uploadRes2 = await app.request('/v1/diagnostics/reports', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify(second.payload),
    });
    expect(uploadRes2.status).toBe(200);
    const uploadBody2 = (await uploadRes2.json()) as ResultEnvelope<DiagnosticReportUploadResponse>;
    expect(uploadBody2.ok).toBe(true);
    if (!uploadBody2.ok) throw new Error('upload 2 failed');
    expect(uploadBody2.value.reportId).toBe(uploadBody1.value.reportId);
    expect(uploadBody2.value.deduplicated).toBe(true);
    expect(uploadBody2.value.occurrenceCount).toBe(2);

    // 3. Regular user cannot read reports (403 FORBIDDEN)
    const forbiddenRes = await app.request('/v1/diagnostics/reports', {
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(forbiddenRes.status).toBe(403);

    // 4. Admin lists, inspects detail (verifying URL scrub), and downloads gzip bundle
    const listRes = await app.request('/v1/diagnostics/reports?domain=mp.weixin.qq.com', {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as ResultEnvelope<CloudDiagnosticReportListResponse>;
    expect(listBody.ok).toBe(true);
    if (!listBody.ok) throw new Error('list failed');
    expect(listBody.value.reports).toHaveLength(1);
    expect(listBody.value.reports[0]?.occurrenceCount).toBe(2);
    expect(listBody.value.reports[0]?.sanitizedUrl).not.toContain('should_be_scrubbed');

    const detailRes = await app.request(`/v1/diagnostics/reports/${uploadBody1.value.reportId}`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as ResultEnvelope<CloudDiagnosticReportDetail>;
    expect(detailBody.ok).toBe(true);

    const bundleRes = await app.request(
      `/v1/diagnostics/reports/${uploadBody1.value.reportId}/bundle`,
      { headers: { authorization: `Bearer ${admin.token}` } },
    );
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers.get('content-type')).toBe('application/gzip');
    const gzBytes = new Uint8Array(await bundleRes.arrayBuffer());
    const unpacked = JSON.parse(gunzipSync(gzBytes).toString('utf8')) as {
      html: string;
      screenshotJpegBase64: string;
    };
    expect(unpacked.html).toContain('Sample failure page');
    expect(unpacked.screenshotJpegBase64.length).toBeGreaterThan(0);

    // 5. Upload a second distinct report with newer timestamp; janitor maxReports=1 prunes first & removes orphaned blob
    const olderKey = `_diagnostics/${first.bundleHash.slice(0, 2)}/${first.bundleHash}.bundle.gz`;
    expect((await blobStorage.exists(olderKey)).ok).toBe(true);

    const third = buildSampleUpload({
      domain: 'www.xiaohongshu.com',
      errorCode: 'CAPTURE_TIMEOUT',
      html: '<html><body><p>Second distinct failure</p></body></html>',
      occurredAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const uploadRes3 = await app.request('/v1/diagnostics/reports', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify(third.payload),
    });
    expect(uploadRes3.status).toBe(201);

    const pruned = await janitor.runOnce();
    expect(
      pruned.deletedReports + (await repos.diagnostics.listReports({ limit: 10 })).length,
    ).toBeGreaterThanOrEqual(1);
    const afterList = await repos.diagnostics.listReports({ limit: 10 });
    expect(afterList).toHaveLength(1);
    expect(afterList[0]?.domain).toBe('www.xiaohongshu.com');

    const olderBlobExists = await blobStorage.exists(olderKey);
    expect(olderBlobExists.ok && olderBlobExists.value).toBe(false);

    siteSpecRegistry.close();
  });
});
