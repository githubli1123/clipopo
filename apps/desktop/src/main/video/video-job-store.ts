import { VideoJobStageSchema } from '../../shared/video-ipc-schemas.js';
import { workspaceKey } from '../db/workspace.js';
import type { LocalStore } from '../db/local-store.js';
import type { MutableVideoJob } from './video-job-builders.js';

export const VIDEO_JOB_QUEUE_KV_KEY = 'video_job_queue_v1';
export const EXPIRED_JOB_ERROR = '旧版任务已停止。若要保存到当前云端账号，请重新添加。';
export const INTERRUPTED_JOB_ERROR = '应用上次退出或异常中断，任务未完成，请点击重试';

export interface VideoJobPersistencePort {
  load(): MutableVideoJob[];
  save(jobs: readonly MutableVideoJob[]): void;
}

const VALID_SOURCE_KINDS = new Set(['local_file', 'url', 'embedded_backfill', 'regenerate_note']);
const VALID_STATUSES = new Set(['queued', 'running', 'failed']);

function sanitizePersistedJob(raw: unknown): MutableVideoJob | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj['id'] === 'string' ? obj['id'] : '';
  const dedupeKey = typeof obj['dedupeKey'] === 'string' ? obj['dedupeKey'] : '';
  const sourceKind = typeof obj['sourceKind'] === 'string' ? obj['sourceKind'] : '';
  const status = typeof obj['status'] === 'string' ? obj['status'] : '';
  if (!id || !dedupeKey || !VALID_SOURCE_KINDS.has(sourceKind) || !VALID_STATUSES.has(status)) {
    return null;
  }
  const now = new Date().toISOString();
  const expired = 'syncPolicy' in obj || obj['expired'] === true;
  const reason = expired ? EXPIRED_JOB_ERROR : status === 'running' ? INTERRUPTED_JOB_ERROR : null;
  const stage = VideoJobStageSchema.safeParse(obj['stage']);
  return {
    id,
    sourceKind: sourceKind as MutableVideoJob['sourceKind'],
    dedupeKey,
    ...(typeof obj['filePath'] === 'string' ? { filePath: obj['filePath'] } : {}),
    ...(typeof obj['url'] === 'string' ? { url: obj['url'] } : {}),
    ...(typeof obj['docId'] === 'string' ? { docId: obj['docId'] } : {}),
    ...(typeof obj['mediaId'] === 'string' ? { mediaId: obj['mediaId'] } : {}),
    ...(typeof obj['forceArchive'] === 'boolean' ? { forceArchive: obj['forceArchive'] } : {}),
    ...(obj['reparseMode'] === 'subtitles_only' || obj['reparseMode'] === 'full_reparse'
      ? { reparseMode: obj['reparseMode'] }
      : {}),
    ...(obj['targetMode'] === 'overwrite' || obj['targetMode'] === 'copy'
      ? { targetMode: obj['targetMode'] }
      : {}),
    sourceLabel: typeof obj['sourceLabel'] === 'string' ? obj['sourceLabel'] : id,
    displayTitle: typeof obj['displayTitle'] === 'string' ? obj['displayTitle'] : id,
    ...(expired ? { expired: true } : {}),
    status: reason ? 'failed' : (status as MutableVideoJob['status']),
    stage: stage.success ? stage.data : 'queued',
    message: reason ?? (typeof obj['message'] === 'string' ? obj['message'] : ''),
    steps: [],
    queuePosition: 0,
    error: reason ?? (typeof obj['error'] === 'string' ? obj['error'] : null),
    createdAt: typeof obj['createdAt'] === 'string' ? obj['createdAt'] : now,
    updatedAt: reason ? now : typeof obj['updatedAt'] === 'string' ? obj['updatedAt'] : now,
  };
}

export function createKvVideoJobStore(
  kv: Pick<LocalStore, 'getKv' | 'setKv' | 'getAuthSession'>,
): VideoJobPersistencePort {
  return {
    load(): MutableVideoJob[] {
      const session = kv.getAuthSession();
      if (!session) return [];
      const raw = kv.getKv(workspaceKey(VIDEO_JOB_QUEUE_KV_KEY, session));
      if (!raw) return [];
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const jobs: MutableVideoJob[] = [];
        for (const item of parsed) {
          const valid = sanitizePersistedJob(item);
          if (valid) jobs.push(valid);
        }
        return jobs;
      } catch {
        return [];
      }
    },
    save(jobs: readonly MutableVideoJob[]): void {
      const session = kv.getAuthSession();
      if (!session) return;
      const compact = jobs
        .filter((j) => j.status === 'queued' || j.status === 'running' || j.status === 'failed')
        .map((j) => ({
          id: j.id,
          sourceKind: j.sourceKind,
          dedupeKey: j.dedupeKey,
          ...(j.filePath !== undefined ? { filePath: j.filePath } : {}),
          ...(j.url !== undefined ? { url: j.url } : {}),
          ...(j.docId !== undefined ? { docId: j.docId } : {}),
          ...(j.mediaId !== undefined ? { mediaId: j.mediaId } : {}),
          ...(j.forceArchive !== undefined ? { forceArchive: j.forceArchive } : {}),
          ...(j.reparseMode !== undefined ? { reparseMode: j.reparseMode } : {}),
          ...(j.targetMode !== undefined ? { targetMode: j.targetMode } : {}),
          sourceLabel: j.sourceLabel,
          displayTitle: j.displayTitle,
          ...(j.expired ? { expired: true } : {}),
          status: j.status,
          stage: j.stage,
          message: j.message,
          error: j.error,
          createdAt: j.createdAt,
          updatedAt: j.updatedAt,
        }));
      kv.setKv(workspaceKey(VIDEO_JOB_QUEUE_KV_KEY, session), JSON.stringify(compact));
    },
  };
}
