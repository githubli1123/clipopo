import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { buildDiagnosticFingerprint, type ClipTraceRecord } from '@clipopo/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createClipTraceRecorder } from './trace-recorder.js';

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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeRecord(overrides?: Partial<ClipTraceRecord>): ClipTraceRecord {
  const outcome = overrides?.outcome ?? 'ok';
  const domain = overrides?.domain ?? 'example.com';
  return {
    traceId: overrides?.traceId ?? 'trace-001',
    taskId: overrides?.taskId ?? 'task-1',
    documentId: overrides?.documentId ?? 'doc-1',
    taskKind: overrides?.taskKind ?? 'article_clip',
    outcome,
    syncPolicyEffective: overrides?.syncPolicyEffective ?? 'cloud_sync',
    domain,
    inputUrl: overrides?.inputUrl ?? 'https://example.com/a?token=supersecret',
    finalUrl: overrides?.finalUrl ?? 'https://example.com/a?token=supersecret',
    startedAt: '2026-12-23T08:00:00.000Z',
    finishedAt: '2026-12-23T08:00:01.000Z',
    totalDurationMs: 1000,
    failedStage: outcome === 'ok' ? null : 'archiving',
    errorCode: outcome === 'ok' ? null : 'MEDIA_ARCHIVE_FAILED',
    errorMessage: outcome === 'ok' ? null : '1 张图片失败',
    degradedReasons: outcome === 'degraded' ? ['MEDIA_ARCHIVE_FAILED'] : [],
    clipRule: 'generic',
    cleanSource: 'local',
    wordCount: 500,
    mediaSummary: { total: 2, local: 2, failed: 0, remoteOnly: 0 },
    mediaFailures: [],
    steps: [],
    hasHtmlSnapshot: false,
    hasScreenshot: false,
    fingerprint: buildDiagnosticFingerprint({
      taskKind: overrides?.taskKind ?? 'article_clip',
      domain,
      failedStage: outcome === 'ok' ? null : 'archiving',
      errorCode: outcome === 'ok' ? null : 'MEDIA_ARCHIVE_FAILED',
      clipRule: 'generic',
    }),
  };
}

describe('ClipTraceRecorder & TracePruner', () => {
  it('writes only lightweight trace.json for ok clips, and compressed html.gz + page.jpg for failed/degraded clips', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'clipopo-trace-rec-'));
    tempDirs.push(rootDir);

    let tick = 0;
    const recorder = createClipTraceRecorder({
      rootDir,
      logger: createNoopLogger(),
      forceFullDump: false,
      now: () => new Date(Date.parse('2026-12-23T08:00:00.000Z') + tick++ * 1000),
    });

    const okSaved = await recorder.record({
      record: makeRecord({ traceId: 'trace-ok', outcome: 'ok', documentId: 'doc-ok' }),
      rawHtml: '<html><body><p>Healthy page</p></body></html>',
      screenshotJpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    });
    expect(okSaved).not.toBeNull();
    expect(okSaved?.record.hasHtmlSnapshot).toBe(false);
    expect(okSaved?.record.hasScreenshot).toBe(false);
    expect(okSaved?.record.inputUrl).not.toContain('supersecret');
    expect(existsSync(join(okSaved!.traceDir, 'trace.json'))).toBe(true);
    expect(existsSync(join(okSaved!.traceDir, 'captured.html.gz'))).toBe(false);
    expect(existsSync(join(okSaved!.traceDir, 'page.jpg'))).toBe(false);

    const degradedSaved = await recorder.record({
      record: makeRecord({
        traceId: 'trace-deg',
        outcome: 'degraded',
        documentId: 'doc-deg',
      }),
      rawHtml: '<html><body><input value="my-secret"/><p>Broken image page</p></body></html>',
      screenshotJpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]),
    });
    expect(degradedSaved).not.toBeNull();
    expect(degradedSaved?.record.hasHtmlSnapshot).toBe(true);
    expect(degradedSaved?.record.hasScreenshot).toBe(true);
    expect(existsSync(join(degradedSaved!.traceDir, 'captured.html.gz'))).toBe(true);
    expect(existsSync(join(degradedSaved!.traceDir, 'page.jpg'))).toBe(true);

    const found = await recorder.findTrace({ documentId: 'doc-deg' });
    expect(found?.record.traceId).toBe('trace-deg');

    const bundle = await recorder.readUploadBundle('trace-deg');
    expect(bundle).not.toBeNull();
    expect(bundle?.bundleSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('enforces maxHeavyBundles and maxBytes quotas strictly', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'clipopo-trace-prune-'));
    tempDirs.push(rootDir);

    let tick = 0;
    const recorder = createClipTraceRecorder({
      rootDir,
      logger: createNoopLogger(),
      policy: {
        maxBytes: 12 * 1024,
        maxTraces: 10,
        maxHeavyBundles: 1,
        retentionDays: 14,
      },
      now: () => new Date(Date.parse('2026-12-23T08:00:00.000Z') + tick++ * 1000),
    });

    const fakeJpeg = new Uint8Array(6 * 1024).fill(0xab);
    const first = await recorder.record({
      record: makeRecord({ traceId: 'trace-1', outcome: 'failed' }),
      screenshotJpeg: fakeJpeg,
    });
    const second = await recorder.record({
      record: makeRecord({ traceId: 'trace-2', outcome: 'failed' }),
      screenshotJpeg: fakeJpeg,
    });

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    // First folder should have its heavy file stripped due to maxHeavyBundles=1
    expect(existsSync(join(first!.traceDir, 'page.jpg'))).toBe(false);
    expect(existsSync(join(second!.traceDir, 'page.jpg'))).toBe(true);

    const stats = await recorder.getStats();
    expect(stats.totalBytes).toBeLessThanOrEqual(12 * 1024);
  });
});
