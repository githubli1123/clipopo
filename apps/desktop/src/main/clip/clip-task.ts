import { isSafeExternalUrl } from './capturer-security.js';
import type { LocalDocument } from '../db/types.js';
import type { LocalStore } from '../db/local-store.js';
import type { ClipJobDto } from '@clipopo/shared';
import {
  buildClipTaskDisplayTitle,
  type ClipQueueUpdateEvent,
  type ClipTaskDto,
  type ClipTaskStage,
} from '../../shared/ipc.js';

function failureStage({
  failedStage: stage = '剪藏',
  pool,
}: Extract<ClipJobDto, { status: 'failed' }>): [ClipTaskStage, string] {
  switch (stage) {
    case 'transcript':
      return ['processing_ai', '语音转写'];
    case 'ai_summary':
      return ['processing_ai', '图文总结'];
    case 'loading':
      return ['loading', pool === 'video' ? '读取视频' : '打开网页'];
    case 'extracting':
      return ['extracting', pool === 'video' ? '采集视频' : '提取正文'];
    case 'cleaning':
      return ['extracting', '提取正文'];
    case 'committing':
      return ['archiving', '保存文档'];
    case 'archiving':
      return ['archiving', '保存附件'];
    default:
      return ['loading', stage];
  }
}

export function projectCompletion(
  job: Extract<ClipJobDto, { status: 'completed' }>,
  doc: LocalDocument,
): NonNullable<ClipQueueUpdateEvent['completed']> {
  return {
    taskId: job.id,
    docId: doc.id,
    title: doc.title,
    ...(job.pool === 'video' && !job.analysis && job.degradedReasons?.length
      ? { degradedReasons: job.degradedReasons }
      : {}),
  };
}

export function sameTaskDisplay(previous: ClipTaskDto | undefined, current: ClipTaskDto): boolean {
  return (
    previous?.updatedAt === current.updatedAt &&
    previous.status === current.status &&
    previous.docId === current.docId &&
    previous.displayTitle === current.displayTitle &&
    previous.verificationExpiresAt === current.verificationExpiresAt &&
    previous.verificationPageClosed === current.verificationPageClosed &&
    previous.error === current.error &&
    previous.stage === current.stage
  );
}

export function projectTask(
  job: ClipJobDto,
  store?: Pick<LocalStore, 'getCloudDocument'>,
  verification?: { expiresAt: string; pageClosed: boolean; pageError?: string },
): ClipTaskDto | null {
  if (job.status === 'completed' || job.status === 'canceled') return null;
  const doc = job.docId && !job.analysis ? store?.getCloudDocument(job.docId) : null;
  const base = {
    id: job.id,
    ...(job.pool === 'video' ? { video: true } : {}),
    ...(job.analysis ? { analysis: true } : {}),
    ...(job.credits ? { credits: job.credits } : {}),
    url: job.url,
    displayTitle:
      doc?.title.trim() ||
      (job.analysis
        ? '视频分析 · ' +
          (job.url.startsWith('clipopo:') ? '本地媒体' : buildClipTaskDisplayTitle(job.url))
        : buildClipTaskDisplayTitle(job.url)),
    ...(job.overwriteDocId
      ? {
          docId: job.overwriteDocId,
          reparseMode: 'full' as const,
          targetMode: 'overwrite' as const,
        }
      : doc?.clipRule === 'restricted_stub' && !doc.deletedAt
        ? { docId: doc.id }
        : {}),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    error: null,
  };
  switch (job.status) {
    case 'failed': {
      const [stage, label] = failureStage(job);
      const error = label + '失败，' + (job.errorMessage ?? job.errorCode);
      return {
        ...base,
        status: 'failed',
        stage,
        failedStage: job.failedStage,
        error,
        message: error,
      };
    }
    case 'queued':
      return {
        ...base,
        status: 'queued',
        stage: 'queued',
        message: job.credits
          ? '本步已结算，等待后续处理'
          : job.analysis
            ? '等待云端分析'
            : '已提交，等待接单',
      };
    case 'leased':
      return {
        ...base,
        status: 'running',
        stage: 'loading',
        message: job.pool === 'video' ? '已接单，正在读取视频' : '已接单，正在打开网页',
      };
    case 'capturing':
      if (verification)
        return {
          ...base,
          status: 'running',
          stage: 'waiting_user',
          verificationExpiresAt: verification.expiresAt,
          verificationPageClosed: verification.pageClosed,
          error: verification.pageError ?? null,
          message:
            verification.pageError ??
            (verification.pageClosed
              ? (job.pool === 'video' ? '已看到视频了吗？' : '已看到正文了吗？') +
                '点击「继续采集」即可。还没看到，可以重新打开网页。'
              : '在内置浏览器完成验证后，回到这里点击「继续采集」。'),
        };
      return {
        ...base,
        status: 'running',
        stage: 'extracting',
        message: job.pool === 'video' ? '正在处理视频素材' : '正在提取正文和保存附件',
      };
    case 'processing_ai':
      return {
        ...base,
        status: 'running',
        stage: 'processing_ai',
        message:
          job.credits?.activeService === 'asr'
            ? '正在转写语音'
            : job.credits?.activeService === 'pro'
              ? '正在使用 Pro 总结内容'
              : job.credits?.activeService === 'flash'
                ? '正在使用 Flash 总结内容'
                : '正在处理分析请求',
      };
    case 'waiting_human':
      if (job.gateReason === 'long_video')
        return {
          ...base,
          status: 'running',
          stage: 'waiting_user',
          gateKind: 'long_video',
          message: '视频超过 120 分钟。继续采集可能需要较多时间和存储空间，不会自动扣分。',
        };
      return {
        ...base,
        status: 'running',
        stage: 'waiting_user',
        message:
          job.gateReason === 'paywall'
            ? '原文需要订阅，任务已暂停'
            : job.gateReason === 'login_required'
              ? '原文需要登录，任务已暂停'
              : '原文需要验证，任务已暂停',
        gateKind: job.gateReason === 'challenge' ? 'challenge' : 'login_wall',
      };
  }
}

export function archiveEmbedded(
  doc: LocalDocument,
  enqueue: (doc: LocalDocument, mediaId: string) => void,
) {
  for (const m of doc.mediaManifest) {
    if (
      (m.kind === 'video' || m.kind === 'embed') &&
      !m.blobHash &&
      (m.kind === 'embed' || !m.archiveState) &&
      m.role !== 'decorative' &&
      m.archiveState !== 'failed' &&
      isSafeExternalUrl(m.sourceUrl)
    )
      enqueue(doc, m.id);
  }
}
