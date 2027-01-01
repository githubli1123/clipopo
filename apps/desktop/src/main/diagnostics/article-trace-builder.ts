import { randomUUID } from 'node:crypto';
import {
  buildDiagnosticFingerprint,
  extractSafeDomain,
  sanitizeDiagnosticUrl,
  type CleanResult,
  type ClipTraceMediaSummary,
  type ClipTraceRecord,
  type ClipTraceStep,
  type DiagnosticOutcome,
  type EffectiveSyncPolicy,
  type MediaArchiveFailureItem,
  type MediaAsset,
} from '@clipopo/shared';

function summarizeMediaManifest(
  manifest: readonly MediaAsset[] | undefined,
): ClipTraceMediaSummary | null {
  if (!manifest) return null;
  let local = 0;
  let failed = 0;
  let remoteOnly = 0;
  for (const item of manifest) {
    if (item.status === 'local') local += 1;
    else if (item.status === 'failed') failed += 1;
    else if (item.status === 'remote_only') remoteOnly += 1;
  }
  return { total: manifest.length, local, failed, remoteOnly };
}

export function detectArticleDegradedReasons(params: {
  readonly cleanResult: Extract<CleanResult, { status: 'ok' }>;
  readonly mediaFailures: readonly MediaArchiveFailureItem[];
}): string[] {
  const reasons: string[] = [];
  if (params.mediaFailures.length > 0) {
    reasons.push('MEDIA_ARCHIVE_FAILED');
  }
  if (params.cleanResult.diagnostics?.mediaReconciliation?.missing.length) {
    reasons.push('MEDIA_SLOTS_MISSING');
  }
  if (params.cleanResult.wordCount < 40 && params.cleanResult.media.length === 0) {
    reasons.push('EMPTY_OR_SHORT_CONTENT');
  }
  if (params.cleanResult.diagnostics?.fallbackFrom) {
    reasons.push('SITE_SPEC_FALLBACK_USED');
  }
  return reasons;
}

export function buildArticleClipTraceRecord(params: {
  readonly taskId?: string;
  readonly documentId?: string;
  readonly inputUrl: string;
  readonly finalUrl: string;
  readonly syncPolicyEffective: EffectiveSyncPolicy;
  readonly startedAt: string;
  readonly startedAtMs: number;
  readonly finishedAt?: string;
  readonly canceled: boolean;
  readonly cleanSource?: 'cloud' | 'local';
  readonly cleanResult?: CleanResult;
  readonly mediaManifest?: readonly MediaAsset[];
  readonly mediaFailures: readonly MediaArchiveFailureItem[];
  readonly steps: readonly ClipTraceStep[];
  readonly failedStage?: string;
  readonly error?: { readonly code: string; readonly message: string };
}): ClipTraceRecord {
  const finishedAt = params.finishedAt ?? new Date().toISOString();
  const totalDurationMs = Math.max(0, Date.parse(finishedAt) - params.startedAtMs);
  const sanitizedInput = sanitizeDiagnosticUrl(params.inputUrl);
  const sanitizedFinal = sanitizeDiagnosticUrl(params.finalUrl || params.inputUrl);
  const domain = extractSafeDomain(params.finalUrl || params.inputUrl);
  const mediaSummary = summarizeMediaManifest(params.mediaManifest);
  const reconciliation =
    params.cleanResult?.status === 'error'
      ? undefined
      : params.cleanResult?.diagnostics?.mediaReconciliation;
  let missingSummary: string | undefined;
  if (reconciliation?.missing.length) {
    const { candidateCount, missing } = reconciliation;
    const slots = missing.map((item) => item.slotId).join('、');
    missingSummary = `清洗前有 ${candidateCount} 个内容媒体，清洗后缺少 ${missing.length} 个（${slots}）`;
  }

  let outcome: DiagnosticOutcome;
  let failedStage: string | null = params.failedStage ?? null;
  let errorCode: string | null = params.error?.code ?? null;
  let errorMessage: string | null = params.error?.message ?? null;
  let degradedReasons: string[] = [];
  let clipRule: string | null = null;
  let wordCount: number | null = null;

  if (params.cleanResult?.status === 'ok') {
    clipRule = params.cleanResult.rule;
    wordCount = params.cleanResult.wordCount;
  }

  if (params.canceled) {
    outcome = 'canceled';
    failedStage = failedStage ?? 'canceled';
    errorCode = 'CANCELED';
    errorMessage = errorMessage ?? '剪藏已取消';
  } else if (params.error) {
    outcome = 'failed';
    failedStage = failedStage ?? 'unknown';
  } else if (params.cleanResult && params.cleanResult.status !== 'ok') {
    outcome = 'failed';
    failedStage = 'extracting';
    errorCode = params.cleanResult.status === 'no_rule' ? 'NO_RULE' : 'CLEAN_FAILED';
    errorMessage = params.cleanResult.message;
  } else if (params.cleanResult?.status === 'ok') {
    degradedReasons = detectArticleDegradedReasons({
      cleanResult: params.cleanResult,
      mediaFailures: params.mediaFailures,
    });
    if (degradedReasons.length > 0) {
      outcome = 'degraded';
      failedStage = params.mediaFailures.length > 0 ? 'archiving' : 'extracting';
      errorCode = degradedReasons[0] ?? 'DEGRADED';
      errorMessage =
        params.mediaFailures.length > 0
          ? `${String(params.mediaFailures.length)} 项媒体资源归档失败`
          : `正文采集降级：${degradedReasons.join(', ')}`;
    } else {
      outcome = 'ok';
    }
  } else {
    outcome = 'failed';
    failedStage = failedStage ?? 'loading';
    errorCode = 'UNKNOWN';
    errorMessage = '未获取到清洗结果';
  }

  if (missingSummary && !params.canceled) {
    errorMessage =
      errorCode === 'MEDIA_SLOTS_MISSING'
        ? missingSummary.slice(0, 1000)
        : `${errorMessage}。${missingSummary}`.slice(0, 1000);
  }

  const fingerprint = buildDiagnosticFingerprint({
    taskKind: 'article_clip',
    domain,
    failedStage,
    errorCode,
    clipRule,
  });

  return {
    traceId: randomUUID(),
    taskId: params.taskId ?? null,
    documentId: params.documentId ?? null,
    taskKind: 'article_clip',
    outcome,
    syncPolicyEffective: params.syncPolicyEffective,
    domain,
    inputUrl: sanitizedInput,
    finalUrl: sanitizedFinal,
    startedAt: params.startedAt,
    finishedAt,
    totalDurationMs,
    failedStage,
    errorCode,
    errorMessage,
    degradedReasons,
    clipRule,
    cleanSource: params.cleanSource ?? null,
    wordCount,
    mediaSummary,
    mediaFailures: [...params.mediaFailures].slice(0, 30),
    steps: [...params.steps].slice(-60),
    hasHtmlSnapshot: false,
    hasScreenshot: false,
    fingerprint,
  };
}
