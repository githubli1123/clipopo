import { randomUUID } from 'node:crypto';
import {
  buildDiagnosticFingerprint,
  extractSafeDomain,
  sanitizeDiagnosticUrl,
  type AppError,
  type ClipTraceRecord,
  type ClipTraceStep,
  type DiagnosticOutcome,
  type DiagnosticTaskKind,
  type EffectiveSyncPolicy,
  type Result,
} from '@clipopo/shared';
import type { VideoJobDto } from '../../shared/ipc.js';
import type { LocalDocument } from '../db/types.js';

function mapVideoTaskKind(sourceKind: VideoJobDto['sourceKind']): DiagnosticTaskKind {
  switch (sourceKind) {
    case 'local_file':
      return 'local_video';
    case 'url':
      return 'video_url';
    case 'embedded_backfill':
      return 'embedded_backfill';
    case 'regenerate_note':
      return 'regenerate_note';
  }
}

function mapVideoSteps(job: VideoJobDto): ClipTraceStep[] {
  return job.steps.slice(-60).map((entry) => ({
    stage: entry.stage,
    step: entry.method,
    status: /fail|error|失败|拒绝|无音轨/i.test(entry.detail) ? 'warn' : 'ok',
    startedAt: entry.ts,
    durationMs: 0,
    detail: entry.detail.slice(0, 1000),
  }));
}

function detectVideoDegradedReasons(job: VideoJobDto, doc: LocalDocument): string[] {
  const reasons: string[] = [];
  const md = doc.contentMd;
  const stepText = job.steps.map((s) => `${s.method}:${s.detail}`).join('\n');

  if (md.includes('受站点限制或加密') || md.includes('关联本地视频')) {
    reasons.push('L4_METADATA_FALLBACK');
  }
  if (
    md.includes('无音轨') ||
    md.includes('音轨提取失败') ||
    /hasAudio:\s*false|audio_only|no_audio/i.test(stepText)
  ) {
    reasons.push('MISSING_AUDIO_TRACK');
  }
  if (md.includes('暂无可用字幕或转写内容')) {
    reasons.push('TRANSCRIPT_UNAVAILABLE');
  }
  if (
    md.includes('AI 总结未完成') ||
    md.includes('AI 总结失败') ||
    /summary_failed|llm_failed/i.test(stepText)
  ) {
    reasons.push('AI_SUMMARY_DEGRADED');
  }
  if (doc.mediaManifest.some((m) => m.archiveState === 'failed')) {
    reasons.push('VIDEO_ARCHIVE_FAILED');
  }
  return [...new Set(reasons)];
}

export function buildVideoClipTraceRecord(params: {
  readonly job: VideoJobDto;
  readonly result: Result<LocalDocument, AppError>;
  readonly effectivePolicy: EffectiveSyncPolicy;
  readonly durationMs: number;
  readonly canceled: boolean;
  readonly finishedAt?: string;
}): ClipTraceRecord {
  const { job, result, effectivePolicy, durationMs, canceled } = params;
  const finishedAt = params.finishedAt ?? new Date().toISOString();
  const taskKind = mapVideoTaskKind(job.sourceKind);
  const rawUrl =
    (result.ok ? result.value.sourceUrl : null) ??
    (job.sourceKind === 'url' ? job.sourceLabel : '');
  const sanitizedUrl = sanitizeDiagnosticUrl(rawUrl || job.sourceLabel);
  const domain = rawUrl
    ? extractSafeDomain(rawUrl)
    : taskKind === 'local_video'
      ? 'local'
      : 'unknown';
  const steps = mapVideoSteps(job);

  let outcome: DiagnosticOutcome;
  let failedStage: string | null = null;
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  let degradedReasons: string[] = [];
  let documentId: string | null = job.docId ?? null;
  let clipRule: string | null = null;
  let wordCount: number | null = null;

  if (canceled) {
    outcome = 'canceled';
    failedStage = job.stage;
    errorCode = 'CANCELED';
    errorMessage = '视频任务已取消';
  } else if (!result.ok) {
    outcome = 'failed';
    failedStage = job.stage;
    errorCode = result.error.code;
    errorMessage = result.error.message;
  } else {
    const doc = result.value;
    documentId = doc.id;
    clipRule = doc.clipRule;
    wordCount = doc.wordCount;
    degradedReasons = taskKind === 'local_video' ? [] : detectVideoDegradedReasons(job, doc);
    if (degradedReasons.length > 0) {
      outcome = 'degraded';
      failedStage = job.stage;
      errorCode = degradedReasons[0] ?? 'DEGRADED';
      errorMessage = `视频剪藏降级：${degradedReasons.join(', ')}`;
    } else {
      outcome = 'ok';
    }
  }

  const fingerprint = buildDiagnosticFingerprint({
    taskKind,
    domain,
    failedStage,
    errorCode,
    clipRule,
  });

  return {
    traceId: randomUUID(),
    taskId: job.id,
    documentId,
    taskKind,
    outcome,
    syncPolicyEffective: effectivePolicy,
    domain,
    inputUrl: sanitizedUrl,
    finalUrl: sanitizedUrl,
    startedAt: job.createdAt,
    finishedAt,
    totalDurationMs: Math.max(0, Math.round(durationMs)),
    failedStage,
    errorCode,
    errorMessage,
    degradedReasons,
    clipRule,
    cleanSource: null,
    wordCount,
    mediaSummary: null,
    mediaFailures: [],
    steps,
    hasHtmlSnapshot: false,
    hasScreenshot: false,
    fingerprint,
  };
}
