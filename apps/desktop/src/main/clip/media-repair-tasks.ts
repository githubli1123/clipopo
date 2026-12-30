import { randomUUID } from 'node:crypto';
import type { ClipTaskDto, ClipQueueUpdateEvent } from '../../shared/ipc.js';
import type { LocalDocument } from '../db/types.js';
import { runArticleMediaRepair, type MediaRepairDeps } from './article-media-repair.js';

type Repair = { task: ClipTaskDto; controller: AbortController };

// Only an explicit repair can use the browser's existing session to fetch missing images.
export class MediaRepairTasks {
  private readonly repairs = new Map<string, Repair>();
  constructor(
    private readonly deps: MediaRepairDeps,
    private readonly emit: (event?: Omit<ClipQueueUpdateEvent, 'tasks'>) => void,
  ) {}

  list() {
    return [...this.repairs.values()].map((r) => r.task);
  }

  start(doc: LocalDocument) {
    if (this.list().some((t) => t.docId === doc.id && t.status === 'running')) return null;
    const now = new Date().toISOString();
    const task: ClipTaskDto = {
      id: randomUUID(),
      docId: doc.id,
      url: doc.sourceUrl ?? '',
      displayTitle: '补抓图片：' + doc.title,
      status: 'running',
      stage: 'archiving',
      message: '正在补抓缺失图片',
      reparseMode: 'repair_media',
      targetMode: 'overwrite',
      createdAt: now,
      updatedAt: now,
      error: null,
    };
    const controller = new AbortController();
    this.repairs.set(task.id, { task, controller });
    this.emit();
    void this.run(doc, task, controller);
    return task;
  }

  private async run(doc: LocalDocument, task: ClipTaskDto, controller: AbortController) {
    const signal = AbortSignal.any([controller.signal, this.deps.localStore.workspaceSignal]);
    try {
      const result = await runArticleMediaRepair(this.deps, { doc, signal, taskId: task.id });
      if (signal.aborted) return;
      if (!result.ok) throw new Error(result.error.message);
      this.repairs.delete(task.id);
      this.emit({ completed: { taskId: task.id, docId: doc.id, title: result.value.title } });
    } catch (reason) {
      if (signal.aborted) return;
      const error = reason instanceof Error ? reason.message : '补抓图片失败';
      this.repairs.set(task.id, {
        controller,
        task: {
          ...task,
          status: 'failed',
          error,
          message: error,
          updatedAt: new Date().toISOString(),
        },
      });
      this.emit({ failed: { taskId: task.id, title: task.displayTitle, error } });
    }
  }

  remove(id: string) {
    this.repairs.get(id)?.controller.abort();
    return this.repairs.delete(id);
  }

  clear() {
    for (const id of this.repairs.keys()) this.remove(id);
  }
}
