import type { ClipJobDto } from '@clipopo/shared';
import {
  buildClipTaskDisplayTitle,
  type ClipTaskDto,
  type ClipTaskStage,
} from '../../shared/ipc.js';

function failureStage(stage = '剪藏'): [ClipTaskStage, string] {
  switch (stage) {
    case 'transcript':
      return ['processing_ai', '语音转写'];
    case 'ai_summary':
      return ['processing_ai', '图文总结'];
    case 'loading':
      return ['loading', '打开网页'];
    case 'extracting':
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

export function projectTask(
  job: ClipJobDto,
  title?: string,
  verificationExpiresAt?: string,
): ClipTaskDto | null {
  const base = {
    id: job.id,
    ...(job.credits ? { credits: job.credits } : {}),
    url: job.url,
    displayTitle: title?.trim() || buildClipTaskDisplayTitle(job.url),
    ...(job.overwriteDocId
      ? {
          docId: job.overwriteDocId,
          reparseMode: 'full' as const,
          targetMode: 'overwrite' as const,
        }
      : {}),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    error: null,
  };
  switch (job.status) {
    case 'canceled':
    case 'completed':
      return null;
    case 'failed': {
      const [stage, label] = failureStage(job.failedStage);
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
        message: job.credits ? '本步已结算，等待后续处理' : '已提交，等待接单',
      };
    case 'leased':
      return {
        ...base,
        status: 'running',
        stage: 'loading',
        message: job.pool === 'video' ? '已接单，正在读取视频' : '已接单，正在打开网页',
      };
    case 'capturing':
      if (verificationExpiresAt)
        return {
          ...base,
          status: 'running',
          stage: 'waiting_user',
          verificationExpiresAt,
          message: '在内置浏览器完成验证后，回到这里继续采集。',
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
