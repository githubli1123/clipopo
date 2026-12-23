import { z } from 'zod';
import { DevicePlatformSchema } from './auth.js';
import { BlobHashHexSchema } from './primitives.js';

export const LOCAL_DIAGNOSTICS_MAX_BYTES = 25 * 1024 * 1024;
export const LOCAL_DIAGNOSTICS_MAX_TRACES = 50;
export const LOCAL_DIAGNOSTICS_MAX_HEAVY_BUNDLES = 15;
export const LOCAL_DIAGNOSTICS_RETENTION_DAYS = 14;
export const MAX_DIAGNOSTIC_BUNDLE_GZIP_BYTES = 1_536 * 1024;
export const MAX_DIAGNOSTIC_TRACE_JSON_BYTES = 32 * 1024;
export const DIAGNOSTIC_FINGERPRINT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export const DiagnosticTaskKindSchema = z.enum([
  'article_clip',
  'video_url',
  'embedded_backfill',
  'regenerate_note',
  'local_video',
]);

export type DiagnosticTaskKind = z.infer<typeof DiagnosticTaskKindSchema>;

export const CloudDiagnosticTaskKindSchema = z.enum([
  'article_clip',
  'video_url',
  'embedded_backfill',
  'regenerate_note',
]);

export type CloudDiagnosticTaskKind = z.infer<typeof CloudDiagnosticTaskKindSchema>;

export const DiagnosticOutcomeSchema = z.enum(['ok', 'degraded', 'failed', 'canceled']);

export type DiagnosticOutcome = z.infer<typeof DiagnosticOutcomeSchema>;

export const CloudDiagnosticOutcomeSchema = z.enum(['degraded', 'failed']);

export type CloudDiagnosticOutcome = z.infer<typeof CloudDiagnosticOutcomeSchema>;

export const MediaArchiveFailureReasonSchema = z.enum([
  'http_error',
  'timeout',
  'unsafe_url',
  'invalid_mime',
  'empty_or_too_large',
  'network_error',
  'cas_error',
]);

export type MediaArchiveFailureReason = z.infer<typeof MediaArchiveFailureReasonSchema>;

export const MediaArchiveFailureItemSchema = z.object({
  url: z.string().min(1).max(1024),
  kind: z.string().min(1).max(32),
  reason: MediaArchiveFailureReasonSchema,
  httpStatus: z.number().int().optional(),
  attempts: z.number().int().nonnegative(),
});

export type MediaArchiveFailureItem = z.infer<typeof MediaArchiveFailureItemSchema>;

export const ClipTraceStepSchema = z.object({
  stage: z.string().min(1).max(64),
  step: z.string().min(1).max(64),
  status: z.enum(['ok', 'warn', 'error']),
  startedAt: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
  detail: z.string().max(1000).optional(),
});

export type ClipTraceStep = z.infer<typeof ClipTraceStepSchema>;

export const ClipTraceMediaSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  local: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  remoteOnly: z.number().int().nonnegative(),
});

export type ClipTraceMediaSummary = z.infer<typeof ClipTraceMediaSummarySchema>;

export const ClipTraceRecordSchema = z.object({
  traceId: z.string().min(1).max(128),
  taskId: z.string().min(1).max(128).nullable().default(null),
  documentId: z.string().min(1).max(128).nullable().default(null),
  taskKind: DiagnosticTaskKindSchema,
  outcome: DiagnosticOutcomeSchema,
  syncPolicyEffective: z.enum(['local_only', 'cloud_sync']),
  domain: z.string().min(1).max(128),
  inputUrl: z.string().max(1024),
  finalUrl: z.string().max(1024),
  startedAt: z.string().min(1),
  finishedAt: z.string().min(1),
  totalDurationMs: z.number().int().nonnegative(),
  failedStage: z.string().max(64).nullable().default(null),
  errorCode: z.string().max(64).nullable().default(null),
  errorMessage: z.string().max(1000).nullable().default(null),
  degradedReasons: z.array(z.string().max(160)).max(12).default([]),
  clipRule: z.string().max(64).nullable().default(null),
  cleanSource: z.enum(['cloud', 'local']).nullable().default(null),
  wordCount: z.number().int().nonnegative().nullable().default(null),
  mediaSummary: ClipTraceMediaSummarySchema.nullable().default(null),
  mediaFailures: z.array(MediaArchiveFailureItemSchema).max(30).default([]),
  steps: z.array(ClipTraceStepSchema).max(60).default([]),
  hasHtmlSnapshot: z.boolean().default(false),
  hasScreenshot: z.boolean().default(false),
  fingerprint: z.string().min(1).max(256),
});

export type ClipTraceRecord = z.infer<typeof ClipTraceRecordSchema>;

function normalizeFingerprintSegment(raw: string | null | undefined, fallback = 'none'): string {
  const cleaned = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 44);
  return cleaned || fallback;
}

export function buildDiagnosticFingerprint(input: {
  readonly taskKind: DiagnosticTaskKind;
  readonly domain: string;
  readonly failedStage?: string | null;
  readonly errorCode?: string | null;
  readonly clipRule?: string | null;
}): string {
  const kind = normalizeFingerprintSegment(input.taskKind, 'unknown');
  const domain = normalizeFingerprintSegment(input.domain, 'unknown');
  const stage = normalizeFingerprintSegment(input.failedStage, 'none');
  const code = normalizeFingerprintSegment(input.errorCode, 'none');
  const rule = normalizeFingerprintSegment(input.clipRule, 'none');
  return `v1:${kind}:${domain}:${stage}:${code}:${rule}`;
}

export const DiagnosticReportUploadRequestSchema = z.object({
  clientReportId: z.uuid(),
  fingerprint: z.string().min(1).max(256),
  taskKind: CloudDiagnosticTaskKindSchema,
  outcome: CloudDiagnosticOutcomeSchema,
  domain: z.string().min(1).max(128),
  sanitizedUrl: z.string().min(1).max(1024),
  failedStage: z.string().min(1).max(64),
  errorCode: z.string().min(1).max(64),
  errorMessage: z.string().min(1).max(1000),
  degradedReasons: z.array(z.string().max(160)).max(12).default([]),
  clipRule: z.string().max(64).nullable().default(null),
  platform: DevicePlatformSchema,
  appVersion: z.string().min(1).max(32),
  occurredAt: z.string().min(1),
  trace: ClipTraceRecordSchema,
  bundleGzipBase64: z.string().max(2_200_000).optional(),
  bundleSha256: BlobHashHexSchema.optional(),
});

export type DiagnosticReportUploadRequest = z.infer<typeof DiagnosticReportUploadRequestSchema>;

export const DiagnosticReportUploadResponseSchema = z.object({
  reportId: z.string().min(1),
  deduplicated: z.boolean(),
  occurrenceCount: z.number().int().positive(),
});

export type DiagnosticReportUploadResponse = z.infer<typeof DiagnosticReportUploadResponseSchema>;

export const CloudDiagnosticReportSummarySchema = z.object({
  id: z.string().min(1),
  fingerprint: z.string().min(1),
  taskKind: CloudDiagnosticTaskKindSchema,
  outcome: CloudDiagnosticOutcomeSchema,
  domain: z.string().min(1),
  sanitizedUrl: z.string(),
  failedStage: z.string(),
  errorCode: z.string(),
  errorMessage: z.string(),
  degradedReasons: z.array(z.string()),
  clipRule: z.string().nullable(),
  platform: DevicePlatformSchema,
  appVersion: z.string(),
  hasBundle: z.boolean(),
  payloadBytes: z.number().int().nonnegative(),
  occurrenceCount: z.number().int().positive(),
  firstSeenAt: z.string().min(1),
  lastSeenAt: z.string().min(1),
});

export type CloudDiagnosticReportSummary = z.infer<typeof CloudDiagnosticReportSummarySchema>;

export const CloudDiagnosticReportDetailSchema = CloudDiagnosticReportSummarySchema.extend({
  traceSummary: ClipTraceRecordSchema,
});

export type CloudDiagnosticReportDetail = z.infer<typeof CloudDiagnosticReportDetailSchema>;

export const CloudDiagnosticReportListResponseSchema = z.object({
  reports: z.array(CloudDiagnosticReportSummarySchema),
});

export type CloudDiagnosticReportListResponse = z.infer<
  typeof CloudDiagnosticReportListResponseSchema
>;
