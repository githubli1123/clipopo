import type { LoggerPort } from '@clipopo/core';
import {
  createAppError,
  err,
  throwAppError,
  type AppError,
  type Result,
  type SyncPolicy,
  type VideoNoteStyle,
} from '@clipopo/shared';
import type {
  VideoEnqueueLocalResult,
  VideoJobDto,
  VideoJobStage,
  VideoQueueUpdateEvent,
} from '../../shared/ipc.js';
import type { LocalDocument } from '../db/types.js';
import type { LocalVideoImporter } from './local-video-importer.js';
import type { RemoteVideoRunner } from './remote-video-runner.js';
import {
  buildEmbeddedBackfillJob,
  buildLocalFileJobs,
  buildRegenerateNoteJob,
  buildVideoUrlJobs,
  orderVideoJobsForDisplay,
  recomputeVideoQueuePositions,
  toVideoJobDto,
  type MutableVideoJob,
} from './video-job-builders.js';
import type { VideoJobPersistencePort } from './video-job-store.js';

export interface VideoJobFinishedEvent {
  readonly job: VideoJobDto;
  readonly result: Result<LocalDocument, AppError>;
  readonly durationMs: number;
  readonly canceled: boolean;
}

export interface VideoJobQueueDeps {
  readonly localImporter: Pick<LocalVideoImporter, 'importLocalFile'>;
  readonly remoteRunner?: Pick<
    RemoteVideoRunner,
    'clipVideoUrl' | 'backfillEmbeddedVideo' | 'regenerateVideoNote'
  >;
  readonly persistence?: VideoJobPersistencePort;
  readonly logger: LoggerPort;
  readonly onUpdate?: (event: VideoQueueUpdateEvent) => void;
  readonly onJobFinished?: (event: VideoJobFinishedEvent) => void;
}

const MAX_TRACE_ENTRIES = 40;

export type VideoJobTraceCallback = (stage: VideoJobStage, method: string, detail: string) => void;

export class VideoJobQueue {
  private jobs: MutableVideoJob[] = [];
  private readonly canceledJobIds = new Set<string>();
  private activeJobId: string | null = null;
  private activeAbortController: AbortController | null = null;
  private processing = false;
  private disposed = false;

  constructor(private readonly deps: VideoJobQueueDeps) {
    try {
      this.jobs = deps.persistence?.load() ?? [];
    } catch (error: unknown) {
      deps.logger.warn('failed to load persisted video jobs', { error });
      this.jobs = [];
    }
    recomputeVideoQueuePositions(this.jobs);
    if (this.jobs.some((j) => j.status === 'queued')) {
      void this.pump();
    }
  }

  private persist(): void {
    try {
      this.deps.persistence?.save(this.jobs);
    } catch (error: unknown) {
      this.deps.logger.warn('failed to persist video jobs', { error });
    }
  }

  private activeDedupeKeys(): Set<string> {
    return new Set(
      this.jobs
        .filter((j) => j.status === 'queued' || j.status === 'running')
        .map((j) => j.dedupeKey),
    );
  }

  private pushJobs(created: MutableVideoJob[]): void {
    if (created.length === 0) return;
    this.jobs.push(...created);
    recomputeVideoQueuePositions(this.jobs);
    this.persist();
    this.emitUpdate();
    void this.pump();
  }

  enqueueLocalFiles(input: {
    readonly filePaths: readonly string[];
    readonly syncPolicy?: SyncPolicy;
  }): VideoEnqueueLocalResult {
    const { created, skippedDuplicates } = buildLocalFileJobs(
      input.filePaths,
      input.syncPolicy ?? 'inherit',
      this.activeDedupeKeys(),
    );
    if (created.length === 0 && skippedDuplicates === 0) {
      throwAppError('INVALID_INPUT', '未选择有效的本地视频或音频文件', { retryable: false });
    }
    this.pushJobs(created);
    return { enqueued: created.map(toVideoJobDto), skippedDuplicates };
  }

  enqueueVideoUrls(input: {
    readonly urls: readonly string[];
    readonly syncPolicy?: SyncPolicy;
  }): VideoEnqueueLocalResult {
    if (!this.deps.remoteRunner) {
      throwAppError('INTERNAL_ERROR', '远程视频处理器未初始化', { retryable: false });
    }
    const { created, skippedDuplicates } = buildVideoUrlJobs(
      input.urls,
      input.syncPolicy ?? 'inherit',
      this.activeDedupeKeys(),
    );
    if (created.length === 0 && skippedDuplicates === 0) {
      throwAppError('INVALID_INPUT', '未识别到有效的视频链接', { retryable: false });
    }
    this.pushJobs(created);
    return { enqueued: created.map(toVideoJobDto), skippedDuplicates };
  }

  enqueueEmbeddedBackfill(input: {
    readonly docId: string;
    readonly mediaId: string;
    readonly displayTitle?: string;
    readonly forceArchive?: boolean;
  }): VideoJobDto | null {
    if (!this.deps.remoteRunner) return null;
    if (this.activeDedupeKeys().has(`emb:${input.docId}:${input.mediaId}`)) return null;
    const job = buildEmbeddedBackfillJob(input);
    this.pushJobs([job]);
    return toVideoJobDto(job);
  }

  enqueueRegenerateNote(input: {
    readonly docId: string;
    readonly displayTitle?: string;
    readonly noteStyle?: VideoNoteStyle;
  }): VideoJobDto | null {
    if (!this.deps.remoteRunner) return null;
    if (this.activeDedupeKeys().has(`regen:${input.docId}`)) return null;
    const job = buildRegenerateNoteJob(input);
    this.pushJobs([job]);
    return toVideoJobDto(job);
  }

  listJobs(): VideoJobDto[] {
    return orderVideoJobsForDisplay(this.jobs);
  }

  cancelJob(jobId: string): boolean {
    const index = this.jobs.findIndex((j) => j.id === jobId);
    const target = index >= 0 ? this.jobs[index] : undefined;
    if (!target) return false;
    if (target.status === 'queued') {
      this.jobs.splice(index, 1);
      recomputeVideoQueuePositions(this.jobs);
      this.persist();
      this.emitUpdate();
      return true;
    }
    if (target.status === 'running') {
      this.canceledJobIds.add(jobId);
      this.jobs.splice(index, 1);
      recomputeVideoQueuePositions(this.jobs);
      this.persist();
      if (this.activeJobId === jobId) {
        this.activeAbortController?.abort();
      }
      this.emitUpdate();
      return true;
    }
    return false;
  }

  retryJob(jobId: string): VideoJobDto | null {
    const index = this.jobs.findIndex((j) => j.id === jobId && j.status === 'failed');
    if (index === -1) return null;
    const [job] = this.jobs.splice(index, 1);
    if (!job) return null;
    job.status = 'queued';
    job.stage = 'queued';
    job.error = null;
    job.message = '排队等待重试...';
    job.steps = [];
    job.updatedAt = new Date().toISOString();
    this.pushJobs([job]);
    return toVideoJobDto(job);
  }

  dismissJob(jobId: string): boolean {
    const index = this.jobs.findIndex((j) => j.id === jobId && j.status !== 'running');
    if (index === -1) return false;
    this.jobs.splice(index, 1);
    recomputeVideoQueuePositions(this.jobs);
    this.persist();
    this.emitUpdate();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.jobs = [];
    this.canceledJobIds.clear();
    this.activeAbortController?.abort();
  }

  private notifyFinished(
    job: MutableVideoJob,
    result: Result<LocalDocument, AppError>,
    durationMs: number,
    canceled: boolean,
  ): void {
    this.deps.onJobFinished?.({ job: toVideoJobDto(job), result, durationMs, canceled });
  }

  private emitUpdate(extra?: Omit<VideoQueueUpdateEvent, 'jobs'>): void {
    if (this.disposed) return;
    this.deps.onUpdate?.({ jobs: this.listJobs(), ...extra });
  }

  private runJob(
    job: MutableVideoJob,
    signal: AbortSignal,
  ): Promise<Result<LocalDocument, AppError>> {
    const isActive = (): boolean =>
      !this.disposed && !this.canceledJobIds.has(job.id) && job.status === 'running';
    const onProgress = (stage: VideoJobStage, message: string): void => {
      if (!isActive()) return;
      job.stage = stage;
      job.message = message;
      job.updatedAt = new Date().toISOString();
      this.emitUpdate();
    };
    const onTrace: VideoJobTraceCallback = (stage, method, detail) => {
      if (!isActive()) return;
      const ts = new Date().toISOString();
      job.steps = [...job.steps, { stage, method, detail, ts }].slice(-MAX_TRACE_ENTRIES);
      job.updatedAt = ts;
      this.deps.logger.info('video job step', { jobId: job.id, stage, method, detail });
      this.emitUpdate();
    };
    const runOpts = { signal, onProgress, onTrace };
    if (job.sourceKind === 'local_file') {
      return this.deps.localImporter.importLocalFile(
        { taskId: job.id, filePath: job.filePath ?? '', syncPolicy: job.syncPolicy },
        runOpts,
      );
    }
    if (!this.deps.remoteRunner) {
      return Promise.resolve(
        err(createAppError('INTERNAL_ERROR', '远程视频处理器未初始化', { retryable: false })),
      );
    }
    if (job.sourceKind === 'url') {
      return this.deps.remoteRunner.clipVideoUrl(
        { taskId: job.id, url: job.url ?? '', syncPolicy: job.syncPolicy },
        runOpts,
      );
    }
    if (job.sourceKind === 'regenerate_note') {
      return this.deps.remoteRunner.regenerateVideoNote(
        { taskId: job.id, docId: job.docId ?? '', noteStyle: job.noteStyle },
        runOpts,
      );
    }
    return this.deps.remoteRunner.backfillEmbeddedVideo(
      {
        taskId: job.id,
        docId: job.docId ?? '',
        mediaId: job.mediaId ?? '',
        forceArchive: job.forceArchive,
      },
      runOpts,
    );
  }

  private async pump(): Promise<void> {
    if (this.processing || this.disposed) return;
    this.processing = true;
    try {
      while (!this.disposed) {
        const next = this.jobs.find((j) => j.status === 'queued');
        if (!next) break;
        next.status = 'running';
        next.stage = 'probing';
        next.message = '正在探测媒体元信息...';
        next.updatedAt = new Date().toISOString();
        this.activeJobId = next.id;
        const abortController = new AbortController();
        this.activeAbortController = abortController;
        recomputeVideoQueuePositions(this.jobs);
        this.persist();
        this.emitUpdate();

        const startedAtMs = Date.now();
        let res: Result<LocalDocument, AppError>;
        try {
          res = await this.runJob(next, abortController.signal);
        } catch (error: unknown) {
          this.deps.logger.error('video job threw unexpectedly', {
            jobId: next.id,
            sourceKind: next.sourceKind,
            error,
          });
          res = err(
            createAppError(
              'INTERNAL_ERROR',
              error instanceof Error ? error.message : '视频任务发生未预期异常',
              { retryable: false, cause: error },
            ),
          );
        }

        const durationMs = Math.max(0, Date.now() - startedAtMs);
        this.activeJobId = null;
        this.activeAbortController = null;
        if (this.disposed) break;
        if (this.canceledJobIds.has(next.id)) {
          this.canceledJobIds.delete(next.id);
          this.notifyFinished(next, res, durationMs, true);
          continue;
        }

        if (res.ok) {
          this.jobs = this.jobs.filter((j) => j.id !== next.id);
          recomputeVideoQueuePositions(this.jobs);
          this.persist();
          this.notifyFinished(next, res, durationMs, false);
          this.emitUpdate({
            completed: { jobId: next.id, docId: res.value.id, title: res.value.title },
          });
        } else {
          next.status = 'failed';
          next.error = res.error.message;
          next.message = res.error.message;
          next.updatedAt = new Date().toISOString();
          recomputeVideoQueuePositions(this.jobs);
          this.persist();
          this.notifyFinished(next, res, durationMs, false);
          this.deps.logger.warn('video job failed', {
            jobId: next.id,
            sourceKind: next.sourceKind,
            code: res.error.code,
            message: res.error.message,
          });
          this.emitUpdate({
            failed: { jobId: next.id, title: next.displayTitle, error: res.error.message },
          });
        }
      }
    } finally {
      this.activeJobId = null;
      this.activeAbortController = null;
      this.processing = false;
    }
  }
}
