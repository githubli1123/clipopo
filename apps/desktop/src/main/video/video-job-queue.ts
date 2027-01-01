import type { LoggerPort } from '@clipopo/core';
import { createAppError, err, throwAppError, type AppError, type Result } from '@clipopo/shared';
import type {
  ReparseTargetMode,
  VideoEnqueueLocalResult,
  VideoJobDto,
  VideoJobStage,
  VideoQueueUpdateEvent,
  VideoReparseMode,
} from '../../shared/ipc.js';
import type { LocalDocument } from '../db/types.js';
import type { LocalVideoImporter } from './local-video-importer.js';
import type { RemoteVideoRunner } from './remote-video-runner.js';
import {
  buildEmbeddedBackfillJob,
  buildLocalFileJobs,
  buildRegenerateNoteJob,
  buildVideoUrlJobs,
  dispatchVideoJob,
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
  readonly confirmDuration?: (title: string, seconds: number) => Promise<boolean>;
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
  private activeAbortController: AbortController | null = null;
  private processing = false;
  private disposed = false;

  constructor(private readonly deps: VideoJobQueueDeps) {
    this.restore();
  }

  resetWorkspace(): void {
    this.activeAbortController?.abort();
    this.canceledJobIds.clear();
    this.restore();
    this.emitUpdate();
  }

  private restore(): void {
    try {
      this.jobs = this.deps.persistence?.load() ?? [];
    } catch (error: unknown) {
      this.deps.logger.warn('failed to load persisted video jobs', { error });
      this.jobs = [];
    }
    recomputeVideoQueuePositions(this.jobs);
    void this.pump();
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

  enqueueLocalFiles(input: { readonly filePaths: readonly string[] }): VideoEnqueueLocalResult {
    const { created, skippedDuplicates } = buildLocalFileJobs(
      input.filePaths,
      this.activeDedupeKeys(),
    );
    if (created.length === 0 && skippedDuplicates === 0) {
      throwAppError('INVALID_INPUT', '未选择有效的本地视频或音频文件', { retryable: false });
    }
    this.pushJobs(created);
    return { enqueued: created.map(toVideoJobDto), skippedDuplicates };
  }

  enqueueVideoUrls(input: { readonly urls: readonly string[] }): VideoEnqueueLocalResult {
    if (!this.deps.remoteRunner) {
      throwAppError('INTERNAL_ERROR', '远程视频处理器未初始化', { retryable: false });
    }
    const { created, skippedDuplicates } = buildVideoUrlJobs(input.urls, this.activeDedupeKeys());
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
    readonly sourceUrl?: string | null;
    readonly reparseMode?: VideoReparseMode;
    readonly expectedVersion?: number;
    readonly targetMode?: ReparseTargetMode;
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
      this.activeAbortController?.abort();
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
    const isActive = (): boolean => !signal.aborted && !this.disposed && job.status === 'running';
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
    const confirmDuration = async (seconds: number) => {
      if (!isActive()) return false;
      onProgress('probing', '视频超过 120 分钟，等待确认');
      const accepted = await this.deps.confirmDuration?.(job.displayTitle, seconds);
      if (!accepted && isActive()) this.cancelJob(job.id);
      return Boolean(accepted && isActive());
    };
    return dispatchVideoJob(this.deps, job, { signal, onProgress, onTrace, confirmDuration });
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
        this.activeAbortController = null;
        if (this.disposed) break;
        if (this.canceledJobIds.has(next.id)) {
          this.canceledJobIds.delete(next.id);
          this.notifyFinished(next, res, durationMs, true);
          continue;
        }

        if (!this.jobs.includes(next)) continue;
        if (res.ok) {
          this.jobs = this.jobs.filter((j) => j.id !== next.id);
          recomputeVideoQueuePositions(this.jobs);
          this.persist();
          this.notifyFinished(next, res, durationMs, false);
          const asset = next.mediaId
            ? res.value.mediaManifest.find((a) => a.id === next.mediaId)
            : res.value.mediaManifest[0];
          const warning =
            asset?.archiveState === 'failed'
              ? '已保存笔记，原片归档失败'
              : asset?.archiveState === 'needs_confirm'
                ? '已保存笔记，原片待确认归档'
                : res.value.kind === 'video_note' &&
                    res.value.contentMd.includes('> 转写来源：暂无字幕')
                  ? '已保存笔记，未获取到字幕'
                  : undefined;
          this.emitUpdate({
            completed: {
              jobId: next.id,
              docId: res.value.id,
              title: res.value.title,
              ...(warning ? { warning } : {}),
            },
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
      this.activeAbortController = null;
      this.processing = false;
    }
  }
}
