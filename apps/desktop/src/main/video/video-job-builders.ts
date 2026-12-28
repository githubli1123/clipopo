import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import {
  createAppError,
  err,
  type AppError,
  type Result,
  type SyncPolicy,
  type VideoNoteStyle,
} from '@clipopo/shared';
import type {
  ReparseTargetMode,
  VideoJobDto,
  VideoJobStage,
  VideoJobStatus,
  VideoJobTraceEntry,
  VideoReparseMode,
} from '../../shared/ipc.js';
import type { LocalDocument } from '../db/types.js';
import type { LocalVideoImporter } from './local-video-importer.js';
import type { RemoteVideoRunOptions, RemoteVideoRunner } from './remote-video-runner.js';
import { normalizeLocalPathForKey, normalizeVideoUrlForKey } from './video-key-normalizer.js';

export interface MutableVideoJob {
  readonly id: string;
  readonly sourceKind: 'local_file' | 'url' | 'embedded_backfill' | 'regenerate_note';
  readonly dedupeKey: string;
  readonly filePath?: string;
  readonly url?: string;
  readonly docId?: string;
  readonly mediaId?: string;
  readonly forceArchive?: boolean;
  readonly noteStyle?: VideoNoteStyle;
  readonly reparseMode?: VideoReparseMode;
  readonly targetMode?: ReparseTargetMode;
  readonly sourceLabel: string;
  readonly displayTitle: string;
  readonly syncPolicy: SyncPolicy;
  status: VideoJobStatus;
  stage: VideoJobStage;
  message: string;
  steps: VideoJobTraceEntry[];
  queuePosition: number;
  error: string | null;
  readonly createdAt: string;
  updatedAt: string;
}

export function toVideoJobDto(job: MutableVideoJob): VideoJobDto {
  return {
    id: job.id,
    sourceKind: job.sourceKind,
    ...(job.docId ? { docId: job.docId } : {}),
    ...(job.mediaId ? { mediaId: job.mediaId } : {}),
    ...(job.reparseMode ? { reparseMode: job.reparseMode } : {}),
    ...(job.targetMode ? { targetMode: job.targetMode } : {}),
    sourceLabel: job.sourceLabel,
    displayTitle: job.displayTitle,
    syncPolicy: job.syncPolicy,
    status: job.status,
    stage: job.stage,
    message: job.message,
    steps: job.steps,
    queuePosition: job.queuePosition,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

function shortUrlLabel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.hostname}${parsed.pathname}`.slice(0, 64);
  } catch {
    return rawUrl.slice(0, 64);
  }
}

export function buildLocalFileJobs(
  filePaths: readonly string[],
  syncPolicy: SyncPolicy,
  activeKeys: Set<string>,
): { readonly created: MutableVideoJob[]; readonly skippedDuplicates: number } {
  const created: MutableVideoJob[] = [];
  let skippedDuplicates = 0;
  for (const rawPath of filePaths) {
    const normalized = rawPath.trim();
    if (!normalized) continue;
    const dedupeKey = `file:${normalizeLocalPathForKey(normalized)}`;
    if (activeKeys.has(dedupeKey)) {
      skippedDuplicates += 1;
      continue;
    }
    activeKeys.add(dedupeKey);
    const name = basename(normalized) || normalized;
    const now = new Date().toISOString();
    created.push({
      id: randomUUID(),
      sourceKind: 'local_file',
      dedupeKey,
      filePath: normalized,
      sourceLabel: name,
      displayTitle: name,
      syncPolicy,
      status: 'queued',
      stage: 'queued',
      message: '排队等待导入...',
      steps: [],
      queuePosition: 0,
      error: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  return { created, skippedDuplicates };
}

export function buildVideoUrlJobs(
  urls: readonly string[],
  syncPolicy: SyncPolicy,
  activeKeys: Set<string>,
): { readonly created: MutableVideoJob[]; readonly skippedDuplicates: number } {
  const created: MutableVideoJob[] = [];
  let skippedDuplicates = 0;
  for (const rawUrl of urls) {
    const normalized = rawUrl.trim();
    if (!normalized) continue;
    const dedupeKey = `url:${normalizeVideoUrlForKey(normalized)}`;
    if (activeKeys.has(dedupeKey)) {
      skippedDuplicates += 1;
      continue;
    }
    activeKeys.add(dedupeKey);
    const label = shortUrlLabel(normalized);
    const now = new Date().toISOString();
    created.push({
      id: randomUUID(),
      sourceKind: 'url',
      dedupeKey,
      url: normalized,
      sourceLabel: label,
      displayTitle: label,
      syncPolicy,
      status: 'queued',
      stage: 'queued',
      message: '排队等待解析视频...',
      steps: [],
      queuePosition: 0,
      error: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  return { created, skippedDuplicates };
}

export function buildEmbeddedBackfillJob(input: {
  readonly docId: string;
  readonly mediaId: string;
  readonly displayTitle?: string;
  readonly forceArchive?: boolean;
}): MutableVideoJob {
  const label = input.displayTitle?.trim() || `${input.docId}:${input.mediaId}`;
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    sourceKind: 'embedded_backfill',
    dedupeKey: `emb:${input.docId}:${input.mediaId}`,
    docId: input.docId,
    mediaId: input.mediaId,
    forceArchive: input.forceArchive,
    sourceLabel: label,
    displayTitle: input.forceArchive ? `离线保存：${label}` : `回填视频：${label}`,
    syncPolicy: 'inherit',
    status: 'queued',
    stage: 'queued',
    message: '排队等待处理内嵌视频...',
    steps: [],
    queuePosition: 0,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildRegenerateNoteJob(input: {
  readonly docId: string;
  readonly displayTitle?: string;
  readonly sourceUrl?: string | null;
  readonly noteStyle?: VideoNoteStyle;
  readonly reparseMode?: VideoReparseMode;
  readonly targetMode?: ReparseTargetMode;
}): MutableVideoJob {
  const label = input.displayTitle?.trim() || input.docId;
  const isFullReparse = input.reparseMode === 'full_reparse';
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    sourceKind: 'regenerate_note',
    dedupeKey: `regen:${input.docId}`,
    docId: input.docId,
    ...(input.noteStyle ? { noteStyle: input.noteStyle } : {}),
    ...(input.reparseMode ? { reparseMode: input.reparseMode } : {}),
    ...(input.targetMode ? { targetMode: input.targetMode } : {}),
    sourceLabel: input.sourceUrl?.trim() || label,
    displayTitle: isFullReparse ? `重新解析：${label}` : `重新总结：${label}`,
    syncPolicy: 'inherit',
    status: 'queued',
    stage: 'queued',
    message: isFullReparse ? '排队等待完整重新解析视频...' : '排队等待重新生成笔记...',
    steps: [],
    queuePosition: 0,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function recomputeVideoQueuePositions(jobs: readonly MutableVideoJob[]): void {
  const hasRunning = jobs.some((j) => j.status === 'running');
  let position = 1;
  for (const job of jobs) {
    if (job.status === 'queued') {
      job.queuePosition = position;
      const ahead = (hasRunning ? 1 : 0) + (position - 1);
      job.message =
        ahead === 0 ? '即将开始处理...' : `排队中（前方还有 ${String(ahead)} 个视频任务）`;
      position += 1;
    } else {
      job.queuePosition = 0;
    }
  }
}

export function orderVideoJobsForDisplay(jobs: readonly MutableVideoJob[]): VideoJobDto[] {
  recomputeVideoQueuePositions(jobs);
  const running = jobs.filter((j) => j.status === 'running');
  const queued = jobs.filter((j) => j.status === 'queued');
  const failed = jobs.filter((j) => j.status === 'failed');
  return [...running, ...queued, ...failed].map(toVideoJobDto);
}

export function dispatchVideoJob(
  deps: {
    readonly localImporter: Pick<LocalVideoImporter, 'importLocalFile'>;
    readonly remoteRunner?: Pick<
      RemoteVideoRunner,
      'clipVideoUrl' | 'backfillEmbeddedVideo' | 'regenerateVideoNote'
    >;
  },
  job: MutableVideoJob,
  runOpts: RemoteVideoRunOptions,
): Promise<Result<LocalDocument, AppError>> {
  if (job.sourceKind === 'local_file') {
    return deps.localImporter.importLocalFile(
      { taskId: job.id, filePath: job.filePath ?? '', syncPolicy: job.syncPolicy },
      runOpts,
    );
  }
  if (!deps.remoteRunner) {
    return Promise.resolve(
      err(createAppError('INTERNAL_ERROR', '远程视频处理器未初始化', { retryable: false })),
    );
  }
  if (job.sourceKind === 'url') {
    return deps.remoteRunner.clipVideoUrl(
      { taskId: job.id, url: job.url ?? '', syncPolicy: job.syncPolicy },
      runOpts,
    );
  }
  if (job.sourceKind === 'regenerate_note') {
    return deps.remoteRunner.regenerateVideoNote(
      {
        taskId: job.id,
        docId: job.docId ?? '',
        noteStyle: job.noteStyle,
        reparseMode: job.reparseMode,
        targetMode: job.targetMode,
      },
      runOpts,
    );
  }
  return deps.remoteRunner.backfillEmbeddedVideo(
    {
      taskId: job.id,
      docId: job.docId ?? '',
      mediaId: job.mediaId ?? '',
      forceArchive: job.forceArchive,
    },
    runOpts,
  );
}
