import type { ClipEnqueueResult, ClipTaskDto } from '../../shared/ipc.js';
import { buildArticleClipTraceRecord } from '../diagnostics/article-trace-builder.js';
import { workspaceKey } from '../db/workspace.js';
import type { MediaRepairDeps } from './article-media-repair.js';
import type { VideoPlayback, PlaybackSource } from '../video/job-playback.js';
import { throwAppError, type ClipJobDto } from '@clipopo/shared';
import type { ClipJobAccount, ClipJobsClient } from '../sync/clip-jobs-client.js';

// Pages are ordered by creation, not last update. A running job may fall off the first
// page during a busy import, so keep following those job IDs until they finish.
export async function readJobFeed(
  client: Pick<ClipJobsClient, 'list' | 'get'>,
  account: ClipJobAccount,
  head: string | undefined,
  following: readonly string[],
) {
  const byId = new Map<string, ClipJobDto>();
  let cursor: string | undefined;
  let newest: string | undefined;
  do {
    const page = await client.list(account, cursor);
    newest ??= page.jobs[0]?.id;
    for (const job of page.jobs) byId.set(job.id, job);
    cursor = page.nextCursor ?? undefined;
    if (head && page.jobs.some((job) => job.id === head)) break;
  } while (cursor);

  for (const id of following) {
    if (!byId.has(id)) byId.set(id, await client.get(account, id));
  }
  return { head: newest, jobs: byId };
}

export async function syncFeedDocuments(
  store: MediaRepairDeps['localStore'],
  account: ClipJobAccount,
  jobs: ReadonlyMap<string, ClipJobDto>,
  tasks: ReadonlyMap<string, ClipTaskDto>,
  playback: VideoPlayback,
  pull: () => Promise<void>,
) {
  const finished = new Map<
    string,
    { job: Extract<ClipJobDto, { status: 'completed' }>; source?: PlaybackSource }
  >();
  let missingTitle = false;
  for (const job of jobs.values()) {
    if (job.status === 'completed') {
      const source = playback.pending(account, job);
      if (source || tasks.has(job.id)) finished.set(job.id, { job, source });
    } else if (job.status === 'failed' || job.status === 'canceled') {
      if (playback.pending(account, job)) playback.forget(account, job);
    }
    if (
      (job.status === 'waiting_human' || (job.status === 'failed' && !job.analysis)) &&
      job.docId &&
      !store.getCloudDocument(job.docId) &&
      tasks.get(job.id)?.updatedAt !== job.updatedAt
    )
      missingTitle = true;
  }
  if (finished.size || missingTitle) {
    await pull();
    for (const { job, source } of finished.values()) {
      account.signal.throwIfAborted();
      const doc = store.getCloudDocument(job.docId);
      if (!doc || (source && 'minVersion' in source && doc.baseVersion < source.minVersion))
        throwAppError('STORAGE_IO_ERROR', '剪藏完成，文档尚未同步到本机。');
      if (source) {
        await playback.link(account, job.docId, source);
        account.signal.throwIfAborted();
        playback.forget(account, job);
      }
    }
  }
  return finished;
}

// Only the server's final status and elapsed job time are known here.
export async function recordJobFailure(
  deps: MediaRepairDeps,
  account: ClipJobAccount,
  job: ClipJobDto,
) {
  if (!deps.traceRecorder || job.pool !== 'article' || job.status !== 'failed') return;
  const key = workspaceKey('failure-trace:' + job.id, account.session);
  if (deps.localStore.getKv(key) === job.updatedAt) return;
  const stage = job.failedStage ?? 'unknown';
  const startedAtMs = Date.parse(job.createdAt);
  const record = buildArticleClipTraceRecord({
    taskId: job.id,
    documentId: job.overwriteDocId ?? undefined,
    inputUrl: job.url,
    finalUrl: job.url,
    syncPolicyEffective: 'cloud_sync',
    startedAt: job.createdAt,
    startedAtMs,
    finishedAt: job.updatedAt,
    canceled: false,
    mediaFailures: [],
    failedStage: stage,
    error: { code: job.errorCode, message: job.errorMessage ?? job.errorCode },
    steps: [
      {
        stage,
        step: '服务端任务',
        startedAt: job.createdAt,
        durationMs: Math.max(0, Date.parse(job.updatedAt) - startedAtMs),
        status: 'error',
        detail: stage + ' · ' + job.errorCode,
      },
    ],
  });
  const saved = await deps.traceRecorder.record({ record });
  account.signal.throwIfAborted();
  if (saved) deps.localStore.setKv(key, job.updatedAt);
}

export async function resolveBookmarks(
  store: MediaRepairDeps['localStore'],
  pull: () => Promise<void>,
  account: ClipJobAccount,
  duplicates: ClipEnqueueResult['duplicates'],
  failed: NonNullable<ClipEnqueueResult['failed']>,
) {
  const available = (id: string) => store.getCloudDocument(id)?.deletedAt === null;
  if (duplicates.every((d) => available(d.docId))) return duplicates;
  let error = '文档未同步到本机，请稍后重试。';
  try {
    await pull();
  } catch (reason) {
    account.signal.throwIfAborted();
    if (reason instanceof Error) error = reason.message;
  }
  return duplicates.filter((d) => {
    if (available(d.docId)) return true;
    failed.push({ url: d.url, error });
    return false;
  });
}
