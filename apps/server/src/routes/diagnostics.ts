import { createHash, randomUUID } from 'node:crypto';
import type { CloudBlobStoragePort } from '@clipopo/core';
import {
  CloudDiagnosticOutcomeSchema,
  DIAGNOSTIC_FINGERPRINT_COOLDOWN_MS,
  DiagnosticReportUploadRequestSchema,
  MAX_DIAGNOSTIC_BUNDLE_GZIP_BYTES,
  MAX_DIAGNOSTIC_TRACE_JSON_BYTES,
  sanitizeDiagnosticUrl,
  throwAppError,
  toAppException,
  type CloudDiagnosticReportDetail,
  type CloudDiagnosticReportListResponse,
  type CloudDiagnosticReportSummary,
  type DiagnosticReportUploadResponse,
} from '@clipopo/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import type { DiagnosticsJanitor } from '../diagnostics/diagnostics-janitor.js';
import type { AuthUserContext, ServerAppVariables } from '../http.js';
import type { DiagnosticsRepository, StoredDiagnosticReport } from '../repositories/types.js';
import { BODY_LIMITS, createBodyLimitMiddleware } from './body-limit.js';
import { okEnvelope, parseJsonBody, requireAuthUser } from './helpers.js';

export interface DiagnosticsRateLimitConfig {
  readonly windowMs?: number;
  readonly maxRequests?: number;
}

export interface DiagnosticsRoutesDeps {
  readonly repo: DiagnosticsRepository;
  readonly blobStorage: CloudBlobStoragePort;
  readonly authMiddleware: MiddlewareHandler<{ Variables: ServerAppVariables }>;
  readonly adminEmails: readonly string[];
  readonly janitor?: DiagnosticsJanitor;
  readonly rateLimit?: DiagnosticsRateLimitConfig;
  readonly now?: () => Date;
}

const DEFAULT_RATE_WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_RATE_MAX_REQUESTS = 20;

function toSummary(row: StoredDiagnosticReport): CloudDiagnosticReportSummary {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    taskKind: row.taskKind,
    outcome: row.outcome,
    domain: row.domain,
    sanitizedUrl: row.sanitizedUrl,
    failedStage: row.failedStage,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    degradedReasons: [...row.degradedReasons],
    clipRule: row.clipRule,
    platform: row.platform,
    appVersion: row.appVersion,
    hasBundle: Boolean(row.payloadStorageKey),
    payloadBytes: row.payloadBytes,
    occurrenceCount: row.occurrenceCount,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
  };
}

function toDetail(row: StoredDiagnosticReport): CloudDiagnosticReportDetail {
  return {
    ...toSummary(row),
    traceSummary: row.traceSummary,
  };
}

function decodeAndVerifyBundle(
  bundleGzipBase64: string | undefined,
  declaredSha256: string | undefined,
): { readonly bytes: Uint8Array; readonly hash: string; readonly storageKey: string } | null {
  if (!bundleGzipBase64) {
    return null;
  }
  const bytes = new Uint8Array(Buffer.from(bundleGzipBase64, 'base64'));
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DIAGNOSTIC_BUNDLE_GZIP_BYTES) {
    throwAppError('INVALID_INPUT', 'Diagnostic bundle exceeds allowed gzip byte limit', {
      retryable: false,
    });
  }
  if (bytes.byteLength < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    throwAppError('INVALID_INPUT', 'Diagnostic bundle must be gzip-compressed', {
      retryable: false,
    });
  }
  const actualHash = createHash('sha256').update(bytes).digest('hex');
  if (declaredSha256 && declaredSha256.toLowerCase() !== actualHash) {
    throwAppError('INVALID_INPUT', 'Diagnostic bundle sha256 mismatch', { retryable: false });
  }
  return {
    bytes,
    hash: actualHash,
    storageKey: `_diagnostics/${actualHash.slice(0, 2)}/${actualHash}.bundle.gz`,
  };
}

function createPerUserRateLimiter(
  windowMs: number,
  maxRequests: number,
  now: () => Date,
): (userId: string) => void {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (userId: string): void => {
    const nowMs = now().getTime();
    if (buckets.size > 2000) {
      for (const [k, entry] of buckets) {
        if (entry.resetAt <= nowMs) buckets.delete(k);
      }
    }
    const existing = buckets.get(userId);
    if (!existing || existing.resetAt <= nowMs) {
      buckets.set(userId, { count: 1, resetAt: nowMs + windowMs });
      return;
    }
    if (existing.count >= maxRequests) {
      throwAppError('RATE_LIMITED', 'Too many diagnostic reports submitted; try again later', {
        retryable: true,
      });
    }
    existing.count += 1;
  };
}

function requireDiagnosticsAdmin(user: AuthUserContext, adminEmailsSet: ReadonlySet<string>): void {
  if (adminEmailsSet.size === 0 || !adminEmailsSet.has(user.email.toLowerCase())) {
    throwAppError('FORBIDDEN', 'Diagnostics admin access required', { retryable: false });
  }
}

export function createDiagnosticsRoutes(
  deps: DiagnosticsRoutesDeps,
): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();
  const now = deps.now ?? (() => new Date());
  const adminEmailsSet = new Set(deps.adminEmails.map((e) => e.trim().toLowerCase()));
  const checkUserRate = createPerUserRateLimiter(
    deps.rateLimit?.windowMs ?? DEFAULT_RATE_WINDOW_MS,
    deps.rateLimit?.maxRequests ?? DEFAULT_RATE_MAX_REQUESTS,
    now,
  );

  router.use('*', deps.authMiddleware);

  router.post('/reports', createBodyLimitMiddleware(BODY_LIMITS.diagnosticReport), async (c) => {
    const authUser = requireAuthUser(c);
    checkUserRate(authUser.userId);
    const input = await parseJsonBody(c, DiagnosticReportUploadRequestSchema);

    const traceBytes = Buffer.byteLength(JSON.stringify(input.trace), 'utf8');
    if (traceBytes > MAX_DIAGNOSTIC_TRACE_JSON_BYTES) {
      throwAppError('INVALID_INPUT', 'Diagnostic trace exceeds 32KB limit', { retryable: false });
    }

    const bundle = decodeAndVerifyBundle(input.bundleGzipBase64, input.bundleSha256);
    const sanitizedUrl = sanitizeDiagnosticUrl(input.sanitizedUrl);
    const occurredDate = Number.isNaN(Date.parse(input.occurredAt))
      ? now()
      : new Date(input.occurredAt);

    const existingByClient = await deps.repo.findByClientReportId(
      authUser.userId,
      input.clientReportId,
    );
    if (existingByClient) {
      const res: DiagnosticReportUploadResponse = {
        reportId: existingByClient.id,
        deduplicated: true,
        occurrenceCount: existingByClient.occurrenceCount,
      };
      return okEnvelope(c, res, 200);
    }

    const ensureBundleStored = async (): Promise<void> => {
      if (!bundle) return;
      const existsRes = await deps.blobStorage.exists(bundle.storageKey);
      if (existsRes.ok && existsRes.value) return;
      const putRes = await deps.blobStorage.put(
        bundle.storageKey,
        bundle.bytes,
        'application/gzip',
      );
      if (!putRes.ok) {
        throw toAppException(putRes.error);
      }
    };

    const since = new Date(now().getTime() - DIAGNOSTIC_FINGERPRINT_COOLDOWN_MS);
    const recent = await deps.repo.findRecentByFingerprint(
      authUser.userId,
      input.fingerprint,
      since,
    );
    if (recent) {
      let attachBundle = false;
      if (!recent.payloadStorageKey && bundle) {
        await ensureBundleStored();
        attachBundle = true;
      }
      const bumped = await deps.repo.bumpOccurrence(recent.id, {
        lastSeenAt: occurredDate,
        errorMessage: input.errorMessage,
        traceSummary: input.trace,
        ...(attachBundle && bundle
          ? {
              payloadHash: bundle.hash,
              payloadBytes: bundle.bytes.byteLength,
              payloadStorageKey: bundle.storageKey,
            }
          : {}),
      });
      const res: DiagnosticReportUploadResponse = {
        reportId: bumped?.id ?? recent.id,
        deduplicated: true,
        occurrenceCount: bumped?.occurrenceCount ?? recent.occurrenceCount + 1,
      };
      return okEnvelope(c, res, 200);
    }

    await ensureBundleStored();

    const saved = await deps.repo.insertReport({
      id: randomUUID(),
      userId: authUser.userId,
      deviceId: authUser.deviceId,
      clientReportId: input.clientReportId,
      fingerprint: input.fingerprint,
      taskKind: input.taskKind,
      outcome: input.outcome,
      domain: input.domain.toLowerCase(),
      sanitizedUrl,
      failedStage: input.failedStage,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
      degradedReasons: input.degradedReasons,
      clipRule: input.clipRule,
      platform: input.platform,
      appVersion: input.appVersion,
      traceSummary: input.trace,
      payloadHash: bundle?.hash ?? null,
      payloadBytes: bundle?.bytes.byteLength ?? 0,
      payloadStorageKey: bundle?.storageKey ?? null,
      occurredAt: occurredDate,
    });

    deps.janitor?.scheduleBackgroundCheck();

    const res: DiagnosticReportUploadResponse = {
      reportId: saved.id,
      deduplicated: false,
      occurrenceCount: saved.occurrenceCount,
    };
    return okEnvelope(c, res, 201);
  });

  router.get('/reports', async (c) => {
    const authUser = requireAuthUser(c);
    requireDiagnosticsAdmin(authUser, adminEmailsSet);

    const rawOutcome = c.req.query('outcome');
    const parsedOutcome = rawOutcome ? CloudDiagnosticOutcomeSchema.safeParse(rawOutcome) : null;
    if (rawOutcome && (!parsedOutcome || !parsedOutcome.success)) {
      throwAppError('INVALID_INPUT', 'Invalid outcome filter', { retryable: false });
    }
    const domain = c.req.query('domain')?.trim().toLowerCase() || undefined;
    const rawLimit = Number.parseInt(c.req.query('limit') ?? '30', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 30;

    const rows = await deps.repo.listReports({
      outcome: parsedOutcome?.success ? parsedOutcome.data : undefined,
      domain,
      limit,
    });
    const payload: CloudDiagnosticReportListResponse = {
      reports: rows.map(toSummary),
    };
    return okEnvelope(c, payload, 200);
  });

  router.get('/reports/:id', async (c) => {
    const authUser = requireAuthUser(c);
    requireDiagnosticsAdmin(authUser, adminEmailsSet);
    const id = c.req.param('id').trim();
    const row = await deps.repo.getReportById(id);
    if (!row) {
      throwAppError('NOT_FOUND', 'Diagnostic report not found', { retryable: false });
    }
    return okEnvelope(c, toDetail(row), 200);
  });

  router.get('/reports/:id/bundle', async (c) => {
    const authUser = requireAuthUser(c);
    requireDiagnosticsAdmin(authUser, adminEmailsSet);
    const id = c.req.param('id').trim();
    const row = await deps.repo.getReportById(id);
    if (!row || !row.payloadStorageKey) {
      throwAppError('NOT_FOUND', 'Diagnostic bundle not found', { retryable: false });
    }
    const fetched = await deps.blobStorage.get(row.payloadStorageKey);
    if (!fetched.ok) {
      throw toAppException(fetched.error);
    }
    const traceId = c.get('traceId');
    return new Response(Buffer.from(fetched.value.data), {
      status: 200,
      headers: {
        'content-type': 'application/gzip',
        'content-length': String(fetched.value.data.byteLength),
        'x-trace-id': traceId,
      },
    });
  });

  return router;
}
