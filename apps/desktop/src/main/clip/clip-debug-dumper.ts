import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type {
  CaptureMediaHint,
  CaptureMetaHints,
  CaptureProfile,
  CleanResult,
  MediaAsset,
} from '@clipopo/shared';

const DEFAULT_MAX_KEEP = 20;

export interface ClipDebugDumpPayload {
  readonly inputUrl: string;
  readonly capturedAt: string;
  readonly finalUrl: string;
  readonly captureProfile?: CaptureProfile;
  readonly html: string;
  readonly screenshotPng?: Uint8Array;
  readonly metaHints?: CaptureMetaHints;
  readonly mediaHints?: readonly CaptureMediaHint[];
  readonly cleanSource?: 'cloud' | 'local';
  readonly cleanResult?: CleanResult;
  readonly mediaManifest?: readonly MediaAsset[];
  readonly outputMarkdown?: string;
  readonly documentId?: string;
  readonly error?: { readonly code?: string; readonly message: string };
}

export interface ClipDebugDumper {
  dump(payload: ClipDebugDumpPayload): Promise<string | null>;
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

function safeHostSegment(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host.replace(/[^a-z0-9.-]+/g, '-').slice(0, 48) || 'unknown';
  } catch {
    return 'unknown';
  }
}

function summarizeCleanResult(result: CleanResult | undefined): Record<string, unknown> | null {
  if (!result) {
    return null;
  }
  if (result.status === 'ok') {
    return {
      status: result.status,
      rule: result.rule,
      diagnostics: result.diagnostics ?? null,
      doc: result.doc,
      wordCount: result.wordCount,
      mediaCount: result.media.length,
    };
  }
  if (result.status === 'no_rule') {
    return {
      status: result.status,
      domain: result.domain,
      message: result.message,
    };
  }
  return {
    status: result.status,
    message: result.message,
  };
}

function summarizeMedia(manifest: readonly MediaAsset[] | undefined): {
  readonly total: number;
  readonly local: number;
  readonly failed: number;
  readonly pending: number;
  readonly remoteOnly: number;
} | null {
  if (!manifest) {
    return null;
  }
  let local = 0;
  let failed = 0;
  let pending = 0;
  let remoteOnly = 0;
  for (const item of manifest) {
    if (item.status === 'local') local += 1;
    else if (item.status === 'failed') failed += 1;
    else if (item.status === 'remote_only') remoteOnly += 1;
    else pending += 1;
  }
  return { total: manifest.length, local, failed, pending, remoteOnly };
}

async function pruneOldDumps(rootDir: string, maxKeep: number): Promise<void> {
  const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const excess = dirs.length - maxKeep;
  if (excess <= 0) {
    return;
  }
  for (const dirName of dirs.slice(0, excess)) {
    await rm(join(rootDir, dirName), { recursive: true, force: true }).catch(() => undefined);
  }
}

export function createClipDebugDumper(options: {
  readonly rootDir: string;
  readonly logger: LoggerPort;
  readonly maxKeep?: number;
  readonly now?: () => Date;
}): ClipDebugDumper {
  const maxKeep = Math.max(1, options.maxKeep ?? DEFAULT_MAX_KEEP);
  const now = options.now ?? (() => new Date());

  return {
    async dump(payload: ClipDebugDumpPayload): Promise<string | null> {
      try {
        const suffix = (payload.documentId ?? randomUUID())
          .replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 8);
        const folderName = `${formatTimestamp(now())}-${safeHostSegment(payload.finalUrl)}-${suffix}`;
        const dumpDir = join(options.rootDir, folderName);
        await mkdir(dumpDir, { recursive: true });

        const hasScreenshot = Boolean(
          payload.screenshotPng && payload.screenshotPng.byteLength > 0,
        );
        const mediaSummary = summarizeMedia(payload.mediaManifest);
        const cleanSummary = summarizeCleanResult(payload.cleanResult);

        const report = {
          inputUrl: payload.inputUrl,
          finalUrl: payload.finalUrl,
          capturedAt: payload.capturedAt,
          documentId: payload.documentId ?? null,
          captureProfile: payload.captureProfile ?? null,
          htmlBytes: Buffer.byteLength(payload.html, 'utf8'),
          hasScreenshot,
          cleanSource: payload.cleanSource ?? null,
          metaHints: payload.metaHints ?? null,
          mediaHintsCount: payload.mediaHints?.length ?? 0,
          mediaHints: payload.mediaHints ?? [],
          clean: cleanSummary,
          mediaSummary,
          mediaManifest: payload.mediaManifest ?? null,
          error: payload.error ?? null,
        };

        const writes: Array<Promise<void>> = [
          writeFile(join(dumpDir, 'captured.html'), payload.html, 'utf8'),
          writeFile(
            join(dumpDir, 'debug-report.json'),
            `${JSON.stringify(report, null, 2)}\n`,
            'utf8',
          ),
        ];
        if (payload.outputMarkdown !== undefined) {
          writes.push(writeFile(join(dumpDir, 'output.md'), payload.outputMarkdown, 'utf8'));
        }
        if (hasScreenshot && payload.screenshotPng) {
          writes.push(writeFile(join(dumpDir, 'page.png'), payload.screenshotPng));
        }

        await Promise.all(writes);
        await pruneOldDumps(options.rootDir, maxKeep);

        options.logger.info('clip debug dump saved', {
          dumpDir,
          finalUrl: payload.finalUrl,
          cleanSource: payload.cleanSource ?? null,
          status: payload.cleanResult?.status ?? (payload.error ? 'error' : 'unknown'),
          rule: payload.cleanResult?.status === 'ok' ? payload.cleanResult.rule : null,
          hasScreenshot,
          mediaTotal: mediaSummary?.total ?? 0,
          mediaFailed: mediaSummary?.failed ?? 0,
        });
        return dumpDir;
      } catch (error: unknown) {
        options.logger.warn('failed to write clip debug dump', { error });
        return null;
      }
    },
  };
}
