import { randomUUID } from 'node:crypto';
import type { LoggerPort } from '@clipopo/core';
import { extractHttpUrlFromInput, throwAppError, type SyncPolicy } from '@clipopo/shared';
import {
  buildClipTaskDisplayTitle,
  type ClipEnqueueResult,
  type ClipProgressEvent,
  type ClipQueueUpdateEvent,
  type ClipTaskDto,
  type ClipTaskStage,
  type ClipTaskStatus,
} from '../../shared/ipc.js';
import type { ClipService } from './clip-service.js';

interface MutableClipTask {
  readonly id: string;
  readonly url: string;
  readonly displayTitle: string;
  readonly syncPolicy: SyncPolicy;
  status: ClipTaskStatus;
  stage: ClipTaskStage;
  message: string;
  gateKind?: 'login_wall' | 'challenge';
  siteLabel?: string;
  queuePosition: number;
  error: string | null;
  readonly createdAt: string;
  updatedAt: string;
}

export interface ClipQueueServiceDeps {
  readonly clipService: Pick<ClipService, 'clipUrl' | 'cancelActiveClip'>;
  readonly logger: LoggerPort;
  readonly onUpdate?: (event: ClipQueueUpdateEvent) => void;
}

function toDto(task: MutableClipTask): ClipTaskDto {
  return {
    id: task.id,
    url: task.url,
    displayTitle: task.displayTitle,
    syncPolicy: task.syncPolicy,
    status: task.status,
    stage: task.stage,
    message: task.message,
    ...(task.gateKind ? { gateKind: task.gateKind } : {}),
    ...(task.siteLabel ? { siteLabel: task.siteLabel } : {}),
    queuePosition: task.queuePosition,
    error: task.error,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

export class ClipQueueService {
  private tasks: MutableClipTask[] = [];
  private readonly canceledTaskIds = new Set<string>();
  private processing = false;
  private disposed = false;

  constructor(private readonly deps: ClipQueueServiceDeps) {}

  enqueue(input: {
    readonly urls: readonly string[];
    readonly syncPolicy?: SyncPolicy;
  }): ClipEnqueueResult {
    const syncPolicy: SyncPolicy = input.syncPolicy ?? 'inherit';
    const activeUrls = new Set(
      this.tasks.filter((t) => t.status === 'queued' || t.status === 'running').map((t) => t.url),
    );
    const created: MutableClipTask[] = [];
    let skippedDuplicates = 0;

    for (const raw of input.urls) {
      const normalized = extractHttpUrlFromInput(raw);
      if (!normalized) {
        continue;
      }
      if (activeUrls.has(normalized)) {
        skippedDuplicates += 1;
        continue;
      }
      activeUrls.add(normalized);
      const now = new Date().toISOString();
      created.push({
        id: randomUUID(),
        url: normalized,
        displayTitle: buildClipTaskDisplayTitle(normalized),
        syncPolicy,
        status: 'queued',
        stage: 'queued',
        message: '排队等待采集...',
        queuePosition: 0,
        error: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (created.length === 0 && skippedDuplicates === 0) {
      throwAppError('INVALID_INPUT', '未识别到有效的 http/https 网页链接', { retryable: false });
    }

    if (created.length > 0) {
      this.tasks.push(...created);
      this.recomputeQueuePositions();
      this.emitUpdate();
      void this.pump();
    }

    return {
      enqueued: created.map(toDto),
      skippedDuplicates,
    };
  }

  listTasks(): ClipTaskDto[] {
    this.recomputeQueuePositions();
    const running = this.tasks.filter((t) => t.status === 'running');
    const queued = this.tasks.filter((t) => t.status === 'queued');
    const failed = this.tasks.filter((t) => t.status === 'failed');
    return [...running, ...queued, ...failed].map(toDto);
  }

  cancelTask(taskId: string): boolean {
    const index = this.tasks.findIndex((t) => t.id === taskId);
    if (index === -1) {
      return false;
    }
    const target = this.tasks[index];
    if (!target) {
      return false;
    }
    if (target.status === 'queued') {
      this.tasks.splice(index, 1);
      this.recomputeQueuePositions();
      this.emitUpdate();
      return true;
    }
    if (target.status === 'running') {
      this.canceledTaskIds.add(taskId);
      this.tasks.splice(index, 1);
      this.recomputeQueuePositions();
      this.deps.clipService.cancelActiveClip();
      this.emitUpdate();
      return true;
    }
    return false;
  }

  retryTask(taskId: string): ClipTaskDto | null {
    const index = this.tasks.findIndex((t) => t.id === taskId && t.status === 'failed');
    if (index === -1) {
      return null;
    }
    const [task] = this.tasks.splice(index, 1);
    if (!task) {
      return null;
    }
    task.status = 'queued';
    task.stage = 'queued';
    task.error = null;
    task.gateKind = undefined;
    task.siteLabel = undefined;
    task.message = '排队等待采集...';
    task.updatedAt = new Date().toISOString();
    this.tasks.push(task);
    this.recomputeQueuePositions();
    this.emitUpdate();
    void this.pump();
    return toDto(task);
  }

  dismissTask(taskId: string): boolean {
    const index = this.tasks.findIndex((t) => t.id === taskId && t.status !== 'running');
    if (index === -1) {
      return false;
    }
    this.tasks.splice(index, 1);
    this.recomputeQueuePositions();
    this.emitUpdate();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.tasks = [];
    this.canceledTaskIds.clear();
    this.deps.clipService.cancelActiveClip();
  }

  private recomputeQueuePositions(): void {
    const hasRunning = this.tasks.some((t) => t.status === 'running');
    let position = 1;
    for (const task of this.tasks) {
      if (task.status === 'queued') {
        task.queuePosition = position;
        const ahead = (hasRunning ? 1 : 0) + (position - 1);
        task.message =
          ahead === 0 ? '即将开始采集...' : `排队中（前方还有 ${String(ahead)} 个任务）`;
        position += 1;
      } else {
        task.queuePosition = 0;
      }
    }
  }

  private emitUpdate(extra?: Omit<ClipQueueUpdateEvent, 'tasks'>): void {
    if (this.disposed) {
      return;
    }
    this.deps.onUpdate?.({
      tasks: this.listTasks(),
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
        const next = this.tasks.find((t) => t.status === 'queued');
        if (!next) {
          break;
        }
        next.status = 'running';
        next.stage = 'loading';
        next.message = '正在打开页面并等待正文就绪...';
        next.updatedAt = new Date().toISOString();
        this.recomputeQueuePositions();
        this.emitUpdate();

        const res = await this.deps.clipService.clipUrl(
          { url: next.url, syncPolicy: next.syncPolicy },
          {
            taskId: next.id,
            onProgress: (event: ClipProgressEvent) => {
              if (this.disposed || this.canceledTaskIds.has(next.id) || next.status !== 'running') {
                return;
              }
              next.stage = event.stage;
              next.message = event.message;
              next.gateKind = event.gateKind;
              next.siteLabel = event.siteLabel;
              next.updatedAt = new Date().toISOString();
              this.emitUpdate();
            },
          },
        );

        if (this.disposed) {
          break;
        }
        if (this.canceledTaskIds.has(next.id)) {
          this.canceledTaskIds.delete(next.id);
          continue;
        }

        if (res.ok) {
          this.tasks = this.tasks.filter((t) => t.id !== next.id);
          this.recomputeQueuePositions();
          this.emitUpdate({
            completed: {
              taskId: next.id,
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
          this.deps.logger.warn('background clip task failed', {
            taskId: next.id,
            url: next.url,
            code: res.error.code,
            message: res.error.message,
          });
          this.emitUpdate({
            failed: {
              taskId: next.id,
              title: next.displayTitle,
              error: res.error.message,
            },
          });
        }
      }
    } finally {
      this.processing = false;
    }
  }
}
