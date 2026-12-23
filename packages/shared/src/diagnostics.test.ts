import { describe, expect, it } from 'vitest';
import {
  buildDiagnosticFingerprint,
  ClipTraceRecordSchema,
  DiagnosticReportUploadRequestSchema,
} from './diagnostics.js';

describe('diagnostics contracts', () => {
  it('builds canonical bounded fingerprints', () => {
    const fp = buildDiagnosticFingerprint({
      taskKind: 'article_clip',
      domain: 'MP.Weixin.QQ.com',
      failedStage: 'archiving',
      errorCode: 'DEGRADED_MEDIA_FAILED',
      clipRule: 'weixin',
    });
    expect(fp).toBe('v1:article_clip:mp.weixin.qq.com:archiving:degraded_media_failed:weixin');
  });

  it('rejects local_video and ok outcomes on cloud upload schema', () => {
    const baseTrace = ClipTraceRecordSchema.parse({
      traceId: 'trace-1',
      taskKind: 'article_clip',
      outcome: 'failed',
      syncPolicyEffective: 'cloud_sync',
      domain: 'example.com',
      inputUrl: 'https://example.com/a',
      finalUrl: 'https://example.com/a',
      startedAt: '2026-12-23T00:00:00.000Z',
      finishedAt: '2026-12-23T00:00:01.000Z',
      totalDurationMs: 1000,
      fingerprint: 'v1:article_clip:example.com:loading:timeout:none',
    });

    const okRes = DiagnosticReportUploadRequestSchema.safeParse({
      clientReportId: '550e8400-e29b-41d4-a716-446655440000',
      fingerprint: baseTrace.fingerprint,
      taskKind: 'article_clip',
      outcome: 'failed',
      domain: 'example.com',
      sanitizedUrl: 'https://example.com/a',
      failedStage: 'loading',
      errorCode: 'TIMEOUT',
      errorMessage: 'Page timed out',
      platform: 'desktop_win',
      appVersion: '0.1.0',
      occurredAt: '2026-12-23T00:00:01.000Z',
      trace: baseTrace,
    });
    expect(okRes.success).toBe(true);

    const localVideoRes = DiagnosticReportUploadRequestSchema.safeParse({
      clientReportId: '550e8400-e29b-41d4-a716-446655440001',
      fingerprint: 'v1:local_video:local:probing:err:none',
      taskKind: 'local_video',
      outcome: 'failed',
      domain: 'local',
      sanitizedUrl: 'file:///video.mp4',
      failedStage: 'probing',
      errorCode: 'ERR',
      errorMessage: 'failed',
      platform: 'desktop_win',
      appVersion: '0.1.0',
      occurredAt: '2026-12-23T00:00:01.000Z',
      trace: baseTrace,
    });
    expect(localVideoRes.success).toBe(false);
  });
});
