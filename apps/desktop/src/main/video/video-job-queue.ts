import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { throwAppError, type SyncPolicy } from '@clipopo/shared';
import type {
  VideoEnqueueLocalResult,
  VideoJobDto,
  VideoJobStage,
  VideoJobStatus,
  VideoQueueUpdateEvent,
} from '../../shared/ipc.js';
import type { LocalVideoImporter } from './local-video-importer.js';

interface MutableVideoJob {
  readonly id: string;
  readonly sourceKind: 'local_file';
  readonly filePath: string;
  readonly sourceLabel: string;
  readonly displayTitle: string;
  readonly syncPolicy: SyncPolicy;
  status: VideoJobStatus;
  stage: VideoJobStage;
  message: string;
  queuePosition: number;
  error: string | null;
  readonly createdAt: string;
  updatedAt: string;
}

export interface VideoJobQueueDeps {
  readonly localImporter: Pick<LocalVideoImporter, 'importLocalFile'>;
  readonly logger: LoggerPort;
  readonly onUpdate?: (event: VideoQueueUpdateEvent) => void;
}

function toDto(job: MutableVideoJob): VideoJobDto {
  return {
    id: job.id,
    sourceKind: job.sourceKind,
    sourceLabel: job.sourceLabel,
    displayTitle: job.displayTitle,
    syncPolicy: job.syncPolicy,
    status: job.status,
    stage: job.stage,
    message: job.message,
    queuePosition: job.queuePosition,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export class VideoJobQueue {
  private jobs: MutableVideoJob[] = [];
  private readonly canceledJobIds = new Set<string>();
  private activeJobId: string | null = null;
  private activeAbortController: AbortController | null = null;
  private processing = false;
  private disposed = false;

  constructor(private readonly deps: VideoJobQueueDeps) {}

  enqueueLocalFiles(input: {
    readonly filePaths: readonly string[];
    readonly syncPolicy?: SyncPolicy;
  }): VideoEnqueueLocalResult {
    const syncPolicy: SyncPolicy = input.syncPolicy ?? 'inherit';
    const activePaths = new Set(
      this.jobs
        .filter((j) => j.status === 'queued' || j.status === 'running')
        .map((j) => j.filePath),
    );
    const created: MutableVideoJob[] = [];
    let skippedDuplicates = 0;

    for (const rawPath of input.filePaths) {
      const normalized = rawPath.trim();
      if (!normalized) {
        continue;
      }
      if (activePaths.has(normalized)) {
        skippedDuplicates += 1;
        continue;
      }
      activePaths.add(normalized);
      const name = basename(normalized) || normalized;
      const now = new Date().toISOString();
      created.push({
        id: randomUUID(),
        sourceKind: 'local_file',
        filePath: normalized,
        sourceLabel: name,
        displayTitle: name,
        syncPolicy,
        status: 'queued',
        stage: 'queued',
        message: '排队等待导入...',
        queuePosition: 0,
        error: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (created.length === 0 && skippedDuplicates === 0) {
      throwAppError('INVALID_INPUT', '未选择有效的本地视频或音频文件', { retryable: false });
    }

    if (created.length > 0) {
      this.jobs.push(...created);
      this.recomputeQueuePositions();
      this.emitUpdate();
      void this.pump();
    }

    return { enqueued: created.map(toDto), skippedDuplicates };
  }

  listJobs(): VideoJobDto[] {
    this.recomputeQueuePositions();
    const running = this.jobs.filter((j) => j.status === 'running');
    const queued = this.jobs.filter((j) => j.status === 'queued');
    const failed = this.jobs.filter((j) => j.status === 'failed');
    return [...running, ...queued, ...failed].map(toDto);
  }

  cancelJob(jobId: string): boolean {
    const index = this.jobs.findIndex((j) => j.id === jobId);
    if (index === -1) {
      return false;
    }
    const target = this.jobs[index];
    if (!target) {
      return false;
    }
    if (target.status === 'queued') {
      this.jobs.splice(index, 1);
      this.recomputeQueuePositions();
      this.emitUpdate();
      return true;
    }
    if (target.status === 'running') {
      this.canceledJobIds.add(jobId);
      this.jobs.splice(index, 1);
      this.recomputeQueuePositions();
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
    if (index === -1) {
      return null;
    }
    const [job] = this.jobs.splice(index, 1);
    if (!job) {
      return null;
    }
    job.status = 'queued';
    job.stage = 'queued';
    job.error = null;
    job.message = '排队等待导入...';
    job.updatedAt = new Date().toISOString();
    this.jobs.push(job);
    this.recomputeQueuePositions();
    this.emitUpdate();
    void this.pump();
    return toDto(job);
  }

  dismissJob(jobId: string): boolean {
    const index = this.jobs.findIndex((j) => j.id === jobId && j.status !== 'running');
    if (index === -1) {
      return false;
    }
    this.jobs.splice(index, 1);
    this.recomputeQueuePositions();
    this.emitUpdate();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.jobs = [];
    this.canceledJobIds.clear();
    this.activeAbortController?.abort();
  }

  private recomputeQueuePositions(): void {
    const hasRunning = this.jobs.some((j) => j.status === 'running');
    let position = 1;
    for (const job of this.jobs) {
      if (job.status === 'queued') {
        job.queuePosition = position;
        const ahead = (hasRunning ? 1 : 0) + (position - 1);
        job.message =
          ahead === 0 ? '即将开始导入...' : `排队中（前方还有 ${String(ahead)} 个视频任务）`;
        position += 1;
      } else {
        job.queuePosition = 0;
      }
    }
  }

  private emitUpdate(extra?: Omit<VideoQueueUpdateEvent, 'jobs'>): void {
    if (this.disposed) {
      return;
    }
    this.deps.onUpdate?.({
      jobs: this.listJobs(),
      ...extra,
    });
  }

  private async pump(): Promise<void> {
    if (this.processing || this.disposed) {
      return;
    }
    this.processing = true;
    try {
      while (!this.disposed) {
        const next = this.jobs.find((j) => j.status === 'queued');
        if (!next) {
          break;
        }
        next.status = 'running';
        next.stage = 'probing';
        next.message = '正在探测媒体元信息...';
        next.updatedAt = new Date().toISOString();
        this.activeJobId = next.id;
        const abortController = new AbortController();
        this.activeAbortController = abortController;
        this.recomputeQueuePositions();
        this.emitUpdate();

        const res = await this.deps.localImporter.importLocalFile(
          {
            taskId: next.id,
            filePath: next.filePath,
            syncPolicy: next.syncPolicy,
          },
          {
            signal: abortController.signal,
            onProgress: (stage, message) => {
              if (this.disposed || this.canceledJobIds.has(next.id) || next.status !== 'running') {
                return;
              }
              next.stage = stage;
              next.message = message;
              next.updatedAt = new Date().toISOString();
              this.emitUpdate();
            },
          },
        );

        this.activeJobId = null;
        this.activeAbortController = null;

        if (this.disposed) {
          break;
        }
        if (this.canceledJobIds.has(next.id)) {
          this.canceledJobIds.delete(next.id);
          continue;
        }

        if (res.ok) {
          this.jobs = this.jobs.filter((j) => j.id !== next.id);
          this.recomputeQueuePositions();
          this.emitUpdate({
            completed: {
              jobId: next.id,
              docId: res.value.id,
              title: res.value.title,
            },
          });
        } else {
          next.status = 'failed';
          next.error = res.error.message;
          next.message = res.error.message;
          next.updatedAt = new Date().toISOString();
          this.recomputeQueuePositions();
          this.deps.logger.warn('video import job failed', {
            jobId: next.id,
            filePath: next.filePath,
            code: res.error.code,
            message: res.error.message,
          });
          this.emitUpdate({
            failed: {
              jobId: next.id,
              title: next.displayTitle,
              error: res.error.message,
            },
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
