import type { ClipJobDto } from '@clipopo/shared';
import {
  buildClipTaskDisplayTitle,
  type ClipTaskDto,
  type ClipTaskStage,
} from '../../shared/ipc.js';

function failureStage(stage = '剪藏'): [ClipTaskStage, string] {
  switch (stage) {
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
      return { ...base, status: 'queued', stage: 'queued', message: '已提交，等待接单' };
    case 'leased':
      return { ...base, status: 'running', stage: 'loading', message: '已接单，正在打开网页' };
    case 'capturing':
      if (verificationExpiresAt)
        return {
          ...base,
          status: 'running',
          stage: 'waiting_user',
          verificationExpiresAt,
          message: '在内置浏览器完成验证后，回到这里继续采集。',
        };
      return { ...base, status: 'running', stage: 'extracting', message: '正在提取正文和保存附件' };
    case 'processing_ai':
      return { ...base, status: 'running', stage: 'extracting', message: '正在处理分析请求' };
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
