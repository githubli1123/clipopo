import { workspaceKey } from '../db/workspace.js';
import type { LocalStore } from '../db/local-store.js';
import type { MutableVideoJob } from './video-job-builders.js';

export const VIDEO_JOB_QUEUE_KV_KEY = 'video_job_queue_v1';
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
  const interrupted = status === 'running';
  return {
    id,
    sourceKind: sourceKind as MutableVideoJob['sourceKind'],
    dedupeKey,
    ...(typeof obj['filePath'] === 'string' ? { filePath: obj['filePath'] } : {}),
    ...(typeof obj['url'] === 'string' ? { url: obj['url'] } : {}),
    ...(typeof obj['docId'] === 'string' ? { docId: obj['docId'] } : {}),
    ...(typeof obj['mediaId'] === 'string' ? { mediaId: obj['mediaId'] } : {}),
    ...(typeof obj['forceArchive'] === 'boolean' ? { forceArchive: obj['forceArchive'] } : {}),
    ...(typeof obj['noteStyle'] === 'string'
      ? { noteStyle: obj['noteStyle'] as MutableVideoJob['noteStyle'] }
      : {}),
    ...(obj['reparseMode'] === 'summary_only' || obj['reparseMode'] === 'full_reparse'
      ? { reparseMode: obj['reparseMode'] }
      : {}),
    ...(obj['targetMode'] === 'overwrite' || obj['targetMode'] === 'copy'
      ? { targetMode: obj['targetMode'] }
      : {}),
    sourceLabel: typeof obj['sourceLabel'] === 'string' ? obj['sourceLabel'] : id,
    displayTitle: typeof obj['displayTitle'] === 'string' ? obj['displayTitle'] : id,
    syncPolicy:
      obj['syncPolicy'] === 'local_only' || obj['syncPolicy'] === 'cloud_sync'
        ? obj['syncPolicy']
        : 'inherit',
    status: interrupted ? 'failed' : (status as MutableVideoJob['status']),
    stage: typeof obj['stage'] === 'string' ? (obj['stage'] as MutableVideoJob['stage']) : 'queued',
    message: interrupted
      ? INTERRUPTED_JOB_ERROR
      : typeof obj['message'] === 'string'
        ? obj['message']
        : '',
    steps: [],
    queuePosition: 0,
    error: interrupted
      ? INTERRUPTED_JOB_ERROR
      : typeof obj['error'] === 'string'
        ? obj['error']
        : null,
    createdAt: typeof obj['createdAt'] === 'string' ? obj['createdAt'] : now,
    updatedAt: interrupted ? now : typeof obj['updatedAt'] === 'string' ? obj['updatedAt'] : now,
  };
}

export function createKvVideoJobStore(
  kv: Pick<LocalStore, 'getKv' | 'setKv' | 'getAuthSession'>,
): VideoJobPersistencePort {
  const key = (): string => workspaceKey(VIDEO_JOB_QUEUE_KV_KEY, kv.getAuthSession());
  return {
    load(): MutableVideoJob[] {
      const raw = kv.getKv(key());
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
          ...(j.noteStyle !== undefined ? { noteStyle: j.noteStyle } : {}),
          ...(j.reparseMode !== undefined ? { reparseMode: j.reparseMode } : {}),
          ...(j.targetMode !== undefined ? { targetMode: j.targetMode } : {}),
          sourceLabel: j.sourceLabel,
          displayTitle: j.displayTitle,
          syncPolicy: j.syncPolicy,
          status: j.status,
          stage: j.stage,
          message: j.message,
          error: j.error,
          createdAt: j.createdAt,
          updatedAt: j.updatedAt,
        }));
      kv.setKv(key(), JSON.stringify(compact));
    },
  };
}
