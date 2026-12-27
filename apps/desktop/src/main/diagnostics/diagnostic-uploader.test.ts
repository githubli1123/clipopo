import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { buildDiagnosticFingerprint, ok, type ClipTraceRecord } from '@clipopo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import { DiagnosticUploadService } from './diagnostic-uploader.js';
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

function createSampleTrace(overrides?: Partial<ClipTraceRecord>): ClipTraceRecord {
  const taskKind = overrides?.taskKind ?? 'article_clip';
  const domain = overrides?.domain ?? 'mp.weixin.qq.com';
  const failedStage = overrides?.failedStage ?? 'archiving';
  const errorCode = overrides?.errorCode ?? 'MEDIA_ARCHIVE_FAILED';
  return {
    traceId: overrides?.traceId ?? 'trace-abc',
    taskId: 'task-1',
    documentId: 'doc-1',
    taskKind,
    outcome: overrides?.outcome ?? 'failed',
    syncPolicyEffective: overrides?.syncPolicyEffective ?? 'cloud_sync',
    domain,
    inputUrl: `https://${domain}/s/1`,
    finalUrl: `https://${domain}/s/1`,
    startedAt: '2026-12-23T08:00:00.000Z',
    finishedAt: '2026-12-23T08:00:01.000Z',
    totalDurationMs: 1000,
    failedStage,
    errorCode,
    errorMessage: 'Image failed',
    degradedReasons: [],
    clipRule: 'weixin',
    cleanSource: 'local',
    wordCount: 0,
    mediaSummary: null,
    mediaFailures: [],
    steps: [],
    hasHtmlSnapshot: false,
    hasScreenshot: false,
    fingerprint: buildDiagnosticFingerprint({
      taskKind,
      domain,
      failedStage,
      errorCode,
      clipRule: 'weixin',
    }),
  };
}

describe('DiagnosticUploadService privacy & cooldown boundaries', () => {
  it('blocks local_only, local_video, ok, canceled, unauthenticated, disabled toggle, and 24h duplicate fingerprint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-diag-up-'));
    tempDirs.push(dir);
    const localStore = new LocalStore(join(dir, 'clipopo.db'));
    const logger = createNoopLogger();
    const recorder = createClipTraceRecorder({
      rootDir: join(dir, 'clip-traces'),
      logger,
    });
    const uploadMock = vi.fn(() =>
      Promise.resolve(ok({ reportId: 'r-1', deduplicated: false, occurrenceCount: 1 })),
    );

    const nowMs = Date.parse('2026-12-23T08:00:00.000Z');
    const uploader = new DiagnosticUploadService({
      localStore,
      recorder,
      cloudClient: { uploadDiagnosticReport: uploadMock },
      logger,
      appVersion: '0.1.0',
      platform: 'desktop_win',
      nowMs: () => nowMs,
    });

    try {
      // Unauthenticated -> blocked
      expect(uploader.enqueueIfEligible(createSampleTrace({ traceId: 't-unauth' }))).toBe(false);

      localStore.setAuthSession({
        serverUrl: 'http://127.0.0.1:8788',
        accessToken: 'jwt-token',
        user: { id: 'u1', email: 'u@example.com', createdAt: '2026-12-23T00:00:00.000Z' },
        device: {
          id: 'd1',
          userId: 'u1',
          name: 'win',
          platform: 'desktop_win',
          lastSeenAt: '2026-12-23T00:00:00.000Z',
          createdAt: '2026-12-23T00:00:00.000Z',
        },
      });

      // Strictly forbidden cases
      expect(
        uploader.enqueueIfEligible(
          createSampleTrace({ traceId: 't-local', syncPolicyEffective: 'local_only' }),
        ),
      ).toBe(false);
      expect(
        uploader.enqueueIfEligible(
          createSampleTrace({ traceId: 't-local-vid', taskKind: 'local_video' }),
        ),
      ).toBe(false);
      expect(
        uploader.enqueueIfEligible(createSampleTrace({ traceId: 't-ok', outcome: 'ok' })),
      ).toBe(false);
      expect(
        uploader.enqueueIfEligible(createSampleTrace({ traceId: 't-cancel', outcome: 'canceled' })),
      ).toBe(false);

      // Toggle off -> blocked
      uploader.setUploadEnabled(false);
      expect(uploader.enqueueIfEligible(createSampleTrace({ traceId: 't-off' }))).toBe(false);
      uploader.setUploadEnabled(true);

      // Eligible cloud_sync failure -> persisted & uploaded once
      const eligible = createSampleTrace({ traceId: 't-eligible' });
      const saved = await recorder.record({
        record: eligible,
        rawHtml: '<html><body><p>Err page</p></body></html>',
      });
      expect(saved).not.toBeNull();
      const session = localStore.getAuthSession();
      expect(uploader.enqueueIfEligible(saved!.record)).toBe(true);
      localStore.setAuthSession(null);
      await uploader.flushPending();
      expect(uploadMock).not.toHaveBeenCalled();
      expect(uploader.getPendingCount()).toBe(0);
      localStore.setAuthSession(session);
      expect(uploader.getPendingCount()).toBe(1);
      await uploader.flushPending();
      expect(uploadMock).toHaveBeenCalledTimes(1);

      // Same fingerprint within 24h -> skipped by local cooldown
      expect(uploader.enqueueIfEligible(createSampleTrace({ traceId: 't-dup-24h' }))).toBe(false);
      expect(uploadMock).toHaveBeenCalledTimes(1);
    } finally {
      localStore.close();
    }
  });
});
