import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { LoggerPort } from '@clipopo/core';
import {
  ClipTraceRecordSchema,
  MAX_DIAGNOSTIC_BUNDLE_GZIP_BYTES,
  sanitizeDiagnosticHtml,
  sanitizeDiagnosticUrl,
  type ClipTraceRecord,
} from '@clipopo/shared';
import {
  clearLocalTraceDirectory,
  DEFAULT_TRACE_PRUNE_POLICY,
  getLocalTraceStorageStats,
  pruneLocalTraceDirectory,
  type TracePrunePolicy,
} from './trace-pruner.js';
import type {
  DiagnosticsStorageStats,
  SaveClipTraceInput,
  SavedClipTraceResult,
} from './trace-types.js';

export interface TraceLookupQuery {
  readonly traceId?: string;
  readonly taskId?: string;
  readonly documentId?: string;
}

export interface PackedUploadBundle {
  readonly bundleGzipBase64: string;
  readonly bundleSha256: string;
  readonly byteLength: number;
}

export interface ClipTraceRecorder {
  readonly rootDir: string;
  record(input: SaveClipTraceInput): Promise<SavedClipTraceResult | null>;
  findTrace(
    query: TraceLookupQuery,
  ): Promise<{ readonly traceDir: string; readonly record: ClipTraceRecord } | null>;
  readUploadBundle(traceId: string): Promise<PackedUploadBundle | null>;
  getStats(): Promise<DiagnosticsStorageStats>;
  pruneNow(): Promise<void>;
  clearAll(): Promise<{ readonly removedCount: number; readonly freedBytes: number }>;
}

function formatTimestamp(date: Date): string {
  const pad = (n: number, len = 2): string => String(n).padStart(len, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
    '-',
    pad(date.getMilliseconds(), 3),
  ].join('');
}

function safeSegment(raw: string, maxLen = 36): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, maxLen) || 'unknown'
  );
}

function sanitizeTraceRecord(raw: ClipTraceRecord): ClipTraceRecord {
  const sanitized: ClipTraceRecord = {
    ...raw,
    inputUrl: sanitizeDiagnosticUrl(raw.inputUrl),
    finalUrl: sanitizeDiagnosticUrl(raw.finalUrl),
    errorMessage: raw.errorMessage ? raw.errorMessage.slice(0, 1000) : null,
    degradedReasons: raw.degradedReasons.slice(0, 12).map((r) => r.slice(0, 160)),
    mediaFailures: raw.mediaFailures.slice(0, 30).map((f) => ({
      ...f,
      url: sanitizeDiagnosticUrl(f.url),
    })),
    steps: raw.steps.slice(-60).map((s) => ({
      ...s,
      ...(s.detail ? { detail: s.detail.slice(0, 1000) } : {}),
    })),
  };
  return ClipTraceRecordSchema.parse(sanitized);
}

export function createClipTraceRecorder(options: {
  readonly rootDir: string;
  readonly logger: LoggerPort;
  readonly forceFullDump?: boolean;
  readonly policy?: Partial<TracePrunePolicy>;
  readonly now?: () => Date;
}): ClipTraceRecorder {
  const policy: TracePrunePolicy = { ...DEFAULT_TRACE_PRUNE_POLICY, ...options.policy };
  const now = options.now ?? (() => new Date());

  async function readTraceDirRecord(dirPath: string): Promise<ClipTraceRecord | null> {
    try {
      const text = await readFile(join(dirPath, 'trace.json'), 'utf8');
      const parsed = ClipTraceRecordSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async function findTrace(
    query: TraceLookupQuery,
  ): Promise<{ readonly traceDir: string; readonly record: ClipTraceRecord } | null> {
    if (!query.traceId && !query.taskId && !query.documentId) {
      return null;
    }
    const entries = await readdir(options.rootDir, { withFileTypes: true }).catch(() => []);
    const dirs = entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a));

    for (const dirName of dirs) {
      const traceDir = join(options.rootDir, dirName);
      const record = await readTraceDirRecord(traceDir);
      if (!record) continue;
      if (query.traceId && record.traceId === query.traceId) {
        return { traceDir, record };
      }
      if (query.taskId && record.taskId === query.taskId) {
        return { traceDir, record };
      }
      if (query.documentId && record.documentId === query.documentId) {
        return { traceDir, record };
      }
    }
    return null;
  }

  return {
    rootDir: options.rootDir,

    async record(input: SaveClipTraceInput): Promise<SavedClipTraceResult | null> {
      try {
        const shouldSaveHeavy =
          input.record.outcome === 'failed' ||
          input.record.outcome === 'degraded' ||
          Boolean(options.forceFullDump);

        const cleanHtml =
          shouldSaveHeavy && input.rawHtml && input.rawHtml.length > 0
            ? sanitizeDiagnosticHtml(input.rawHtml)
            : '';
        const hasHtmlSnapshot = cleanHtml.length > 0;
        const hasScreenshot = Boolean(
          shouldSaveHeavy && input.screenshotJpeg && input.screenshotJpeg.byteLength > 0,
        );

        const record = sanitizeTraceRecord({
          ...input.record,
          hasHtmlSnapshot,
          hasScreenshot,
        });

        const suffix = record.traceId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 8) || 'trace';
        const folderName = [
          formatTimestamp(now()),
          safeSegment(record.taskKind, 18),
          safeSegment(record.domain, 36),
          suffix,
        ].join('-');
        const traceDir = join(options.rootDir, folderName);
        await mkdir(traceDir, { recursive: true });

        const writes: Array<Promise<void>> = [
          writeFile(join(traceDir, 'trace.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8'),
        ];

        if (hasHtmlSnapshot) {
          const gzHtml = gzipSync(Buffer.from(cleanHtml, 'utf8'), { level: 6 });
          writes.push(writeFile(join(traceDir, 'captured.html.gz'), gzHtml));
        }
        if (hasScreenshot && input.screenshotJpeg) {
          writes.push(writeFile(join(traceDir, 'page.jpg'), input.screenshotJpeg));
        }
        if (shouldSaveHeavy && input.outputMarkdown !== undefined) {
          writes.push(
            writeFile(join(traceDir, 'output.md'), input.outputMarkdown.slice(0, 200_000), 'utf8'),
          );
        }

        await Promise.all(writes);
        await pruneLocalTraceDirectory(options.rootDir, policy, now().getTime());

        options.logger.info('clip trace recorded', {
          traceId: record.traceId,
          traceDir,
          taskKind: record.taskKind,
          outcome: record.outcome,
          domain: record.domain,
          hasHtmlSnapshot,
          hasScreenshot,
        });

        return { traceId: record.traceId, traceDir, record };
      } catch (error: unknown) {
        options.logger.warn('failed to persist clip trace', { error });
        return null;
      }
    },

    findTrace,

    async readUploadBundle(traceId: string): Promise<PackedUploadBundle | null> {
      const found = await findTrace({ traceId });
      if (!found) return null;

      let html: string | undefined;
      let screenshotJpegBase64: string | undefined;

      try {
        const gz = await readFile(join(found.traceDir, 'captured.html.gz'));
        html = gunzipSync(gz).toString('utf8');
      } catch {
        // Optional HTML snapshot
      }
      try {
        const jpg = await readFile(join(found.traceDir, 'page.jpg'));
        if (jpg.byteLength > 0) {
          screenshotJpegBase64 = jpg.toString('base64');
        }
      } catch {
        // Optional screenshot
      }

      if (!html && !screenshotJpegBase64) {
        return null;
      }

      const pack = (payload: { html?: string; screenshotJpegBase64?: string }): Buffer =>
        gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 6 });

      let gzBytes = pack({
        ...(html ? { html } : {}),
        ...(screenshotJpegBase64 ? { screenshotJpegBase64 } : {}),
      });
      if (gzBytes.byteLength > MAX_DIAGNOSTIC_BUNDLE_GZIP_BYTES && html) {
        // Trim HTML first while preserving screenshot & structure
        gzBytes = pack({
          html: html.slice(0, 400_000),
          ...(screenshotJpegBase64 ? { screenshotJpegBase64 } : {}),
        });
      }
      if (gzBytes.byteLength > MAX_DIAGNOSTIC_BUNDLE_GZIP_BYTES) {
        return null;
      }

      const bundleSha256 = createHash('sha256').update(gzBytes).digest('hex');
      return {
        bundleGzipBase64: gzBytes.toString('base64'),
        bundleSha256,
        byteLength: gzBytes.byteLength,
      };
    },

    getStats: () => getLocalTraceStorageStats(options.rootDir, policy.maxBytes),

    async pruneNow(): Promise<void> {
      await pruneLocalTraceDirectory(options.rootDir, policy, now().getTime());
    },

    clearAll: () => clearLocalTraceDirectory(options.rootDir),
  };
}
