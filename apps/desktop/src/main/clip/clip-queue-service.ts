import { classifyClipUrl, throwAppError, type SubmitClipJob } from '@clipopo/shared';
import type {
  ClipEnqueueInput,
  ClipEnqueueResult,
  ClipQueueUpdateEvent,
  ClipReparseInput,
  ClipTaskDto,
} from '../../shared/ipc.js';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { ClipJobAccount, ClipJobsClient } from '../sync/clip-jobs-client.js';
import type { SyncEngine } from '../sync/sync-engine.js';
import type { MediaRepairDeps } from './article-media-repair.js';
import { isSafeExternalUrl } from './capturer-security.js';
import { readJobFeed } from './clip-job-feed.js';
import { projectTask } from './clip-task.js';
import type { DesktopRunner } from './desktop-runner.js';
import { MediaRepairTasks } from './media-repair-tasks.js';

interface ClipQueueDeps {
  localStore: LocalStore;
  runner: Pick<
    DesktopRunner,
    'verificationFor' | 'cancel' | 'start' | 'dispose' | 'resetWorkspace'
  >;
  client: Pick<ClipJobsClient, 'submit' | 'cancel' | 'get' | 'list'>;
  syncEngine: Pick<SyncEngine, 'syncNow'>;
  repair: MediaRepairDeps;
  onUpdate: (event: ClipQueueUpdateEvent) => void;
  onEmbeddedVideo: (doc: LocalDocument, mediaId: string) => void;
}

export class ClipQueueService {
  private readonly repairs: MediaRepairTasks;
  private readonly tasks = new Map<string, ClipTaskDto>();
  private readonly submitted = new Map<string, SubmitClipJob>();
  private readonly dismissed = new Set<string>();
  private timer?: NodeJS.Timeout;
  private polling?: AbortController;
  private head?: string;
  private pendingVideos: string[] = [];
  private wakePending = false;
  private started = false;
  private lastError?: string;

  constructor(private readonly deps: ClipQueueDeps) {
    this.repairs = new MediaRepairTasks(deps.repair, (event) => this.emit(event));
  }

  listTasks(): ClipTaskDto[] {
    return [...this.repairs.list(), ...this.tasks.values()].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }
  private emit(event: Omit<ClipQueueUpdateEvent, 'tasks'> = {}) {
    this.deps.onUpdate({ tasks: this.listTasks(), ...event });
  }
  private account(): ClipJobAccount {
    const { localStore } = this.deps;
    return { session: localStore.requireAuthSession(), signal: localStore.workspaceSignal };
  }

  start() {
    this.started = true;
    this.deps.runner.start();
    this.schedule(0);
  }
  wake() {
    if (this.polling) this.wakePending = true;
    else this.schedule(0);
  }
  private schedule(delay: number) {
    clearTimeout(this.timer);
    if (!this.started || this.polling || !this.deps.localStore.getAuthSession()) return;
    this.timer = setTimeout(() => void this.poll(), delay);
    this.timer.unref();
  }
  private async poll() {
    const controller = new AbortController();
    this.polling = controller;
    try {
      const account = this.account();
      await this.refresh({
        ...account,
        signal: AbortSignal.any([account.signal, controller.signal]),
      });
      if (this.lastError) this.emit();
      this.lastError = undefined;
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : '无法获取剪藏任务';
      if (this.lastError !== message) this.emit({ syncError: message });
      this.lastError = message;
    } finally {
      if (this.polling === controller) {
        this.polling = undefined;
        const busy = [...this.tasks.values()].some(
          (t) => t.status !== 'failed' && t.stage !== 'waiting_user',
        );
        this.schedule(this.wakePending ? 0 : busy && !this.lastError ? 1500 : 12000);
        this.wakePending = false;
      }
    }
  }

  async refresh(account: ClipJobAccount = this.account()) {
    const active = [...this.tasks.values()]
      .filter((t) => t.status !== 'failed' || t.credits)
      .map((t) => t.id);
    const feed = await readJobFeed(this.deps.client, account, this.head, [
      ...active,
      ...this.pendingVideos,
    ]);
    account.signal.throwIfAborted();
    const finished = [...feed.jobs.values()].filter(
      (job) => job.status === 'completed' && this.tasks.has(job.id),
    );
    const missingTitle = [...feed.jobs.values()].some(
      (job) =>
        job.status === 'waiting_human' &&
        job.docId &&
        !this.deps.localStore.getCloudDocument(job.docId) &&
        this.tasks.get(job.id)?.updatedAt !== job.updatedAt,
    );
    if (finished.length || missingTitle) {
      await this.pull(account);
      if (
        finished.some(
          (job) => job.status === 'completed' && !this.deps.localStore.getCloudDocument(job.docId),
        )
      ) {
        throwAppError('STORAGE_IO_ERROR', '剪藏完成，文档尚未同步到本机。');
      }
    }
    const events: Omit<ClipQueueUpdateEvent, 'tasks'>[] = [];
    let changed = false;
    for (const job of feed.jobs.values()) {
      if (this.dismissed.has(job.id)) continue;
      const previous = this.tasks.get(job.id);
      const expires = this.deps.runner.verificationFor(job);
      const title =
        job.docId && (job.status === 'waiting_human' || job.status === 'capturing')
          ? this.deps.localStore.getCloudDocument(job.docId)?.title
          : undefined;
      const current = projectTask(job, title, expires);
      if (!current) {
        if (job.status === 'completed' && previous) {
          const doc = this.deps.localStore.getDocument(job.docId);
          if (doc && !doc.deletedAt) {
            events.push({ completed: { taskId: job.id, docId: doc.id, title: doc.title } });
            this.archiveEmbedded(job.id, doc);
          }
        }
        this.submitted.delete(job.id);
        if (this.tasks.delete(job.id)) changed = true;
        continue;
      }
      if (
        previous?.updatedAt === current.updatedAt &&
        previous.status === current.status &&
        previous.displayTitle === current.displayTitle &&
        previous.verificationExpiresAt === current.verificationExpiresAt &&
        previous.stage === current.stage
      )
        continue;
      this.tasks.set(job.id, current);
      changed = true;
      if (previous && previous.status !== 'failed' && current.status === 'failed') {
        events.push({
          failed: {
            taskId: job.id,
            title: current.displayTitle,
            error: current.error ?? current.message,
          },
        });
      }
    }
    this.head = feed.head;
    this.pendingVideos = feed.pendingVideos;
    if (events.length) for (const event of events) this.emit(event);
    else if (changed) this.emit();
  }

  private async pull(account: ClipJobAccount) {
    const result = await this.deps.syncEngine.syncNow('clip_jobs');
    account.signal.throwIfAborted();
    if (result.status !== 'ok')
      throwAppError(
        result.errorCode ?? 'STORAGE_IO_ERROR',
        result.error ?? '无法同步剪藏文档，请重新同步。',
      );
  }

  private archiveEmbedded(id: string, doc: LocalDocument) {
    if (!this.submitted.has(id)) return;
    for (const m of doc.mediaManifest) {
      if (
        (m.kind === 'video' || m.kind === 'embed') &&
        !m.blobHash &&
        (m.kind === 'embed' || !m.archiveState) &&
        m.role !== 'decorative' &&
        m.archiveState !== 'failed' &&
        isSafeExternalUrl(m.sourceUrl)
      )
        this.deps.onEmbeddedVideo(doc, m.id);
    }
  }

  private async submit(account: ClipJobAccount, input: SubmitClipJob) {
    if (classifyClipUrl(input.url).kind !== 'article')
      throwAppError('INVALID_INPUT', '独立视频请使用视频笔记入口。');
    const result = await this.deps.client.submit(account, {
      ...input,
      targetDeviceId: account.session.device.id,
    });
    account.signal.throwIfAborted();
    if (result.code === 'DUPLICATE_BOOKMARK') return { docId: result.docId, url: input.url };
    const task = projectTask(result.job);
    if (!task) throwAppError('CONFLICT', '该任务已经结束，请刷新列表。');
    const known = this.tasks.has(task.id);
    this.submitted.set(task.id, input);
    this.tasks.set(task.id, task);
    if (!known) this.emit();
    this.schedule(500);
    return known ? null : task;
  }

  async enqueue(input: ClipEnqueueInput): Promise<ClipEnqueueResult> {
    const account = this.account();
    const enqueued: ClipTaskDto[] = [];
    const duplicates: ClipEnqueueResult['duplicates'] = [];
    const failed: { url: string; error: string }[] = [];
    const urls = new Set(input.urls);
    let skippedDuplicates = input.urls.length - urls.size;
    for (const url of urls) {
      try {
        const result = await this.submit(account, {
          url,
          targetRunner: 'desktop',
          overwriteDocId: input.overwriteDocId,
          saveAsNew: input.saveAsNew,
        });
        if (!result) skippedDuplicates++;
        else if ('id' in result) enqueued.push(result);
        else duplicates.push(result);
      } catch (reason) {
        account.signal.throwIfAborted();
        failed.push({ url, error: reason instanceof Error ? reason.message : '提交失败' });
      }
    }
    const ready = await this.resolveBookmarks(account, duplicates, failed);
    return { enqueued, skippedDuplicates, duplicates: ready, ...(failed.length ? { failed } : {}) };
  }

  private async resolveBookmarks(
    account: ClipJobAccount,
    duplicates: ClipEnqueueResult['duplicates'],
    failed: NonNullable<ClipEnqueueResult['failed']>,
  ) {
    const available = (id: string) => this.deps.localStore.getCloudDocument(id)?.deletedAt === null;
    if (duplicates.every((d) => available(d.docId))) return duplicates;
    let error = '文档未同步到本机，请稍后重试。';
    try {
      await this.pull(account);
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

  async enqueueReparse(input: ClipReparseInput) {
    const account = this.account();
    const doc = this.deps.localStore.getCloudDocument(input.docId);
    if (!doc || doc.deletedAt || doc.kind !== 'article_clip')
      throwAppError('NOT_FOUND', '网页剪藏文档不存在');
    if (input.mode === 'repair_media') return this.repairs.start(doc);
    if (!doc.sourceUrl) throwAppError('INVALID_INPUT', '当前文档缺少来源网址，无法重新采集');
    const result = await this.submit(account, {
      url: doc.sourceUrl,
      targetRunner: 'desktop',
      ...(input.targetMode === 'copy'
        ? { saveAsNew: true, folderPath: doc.folderPath }
        : { overwriteDocId: doc.id }),
    });
    return result && 'id' in result ? result : null;
  }

  async cancelTask(id: string) {
    if (!this.repairs.remove(id)) {
      const account = this.account();
      const result = await this.deps.client.cancel(account, id);
      account.signal.throwIfAborted();
      if (result.id !== id || result.status !== 'canceled') {
        this.schedule(0);
        throwAppError('CONFLICT', '任务已经结束，无法取消。正在刷新结果。');
      }
      this.deps.runner.cancel(id);
      this.dismissed.add(id);
      this.tasks.delete(id);
      this.submitted.delete(id);
    }
    this.emit();
  }

  async retryTask(id: string) {
    const task = this.listTasks().find((t) => t.id === id && t.status === 'failed');
    if (!task) return null;
    if (task.credits) throwAppError('CONFLICT', '请从原分析请求重试这一步。');
    if (task.reparseMode === 'repair_media' && task.docId) {
      const next = await this.enqueueReparse({
        docId: task.docId,
        mode: 'repair_media',
        targetMode: 'overwrite',
      });
      this.dismissTask(id);
      return next;
    }
    const input = this.submitted.get(id) ?? {
      url: task.url,
      overwriteDocId: task.docId,
      targetRunner: 'desktop',
    };
    const result = await this.submit(this.account(), input);
    if (result && !('id' in result))
      throwAppError('CONFLICT', '该链接已收藏。请从采集窗口重新提交并选择如何保存。');
    this.dismissTask(id);
    return result;
  }

  dismissTask(id: string) {
    if (this.tasks.get(id)?.status === 'failed') {
      this.dismissed.add(id);
      this.tasks.delete(id);
      this.submitted.delete(id);
    } else if (this.repairs.list().some((t) => t.id === id && t.status === 'failed'))
      this.repairs.remove(id);
    this.emit();
  }
  resetWorkspace() {
    if (this.started) this.deps.runner.resetWorkspace();
    clearTimeout(this.timer);
    this.polling?.abort();
    this.polling = undefined;
    this.head = undefined;
    this.pendingVideos = [];
    this.lastError = undefined;
    this.tasks.clear();
    this.submitted.clear();
    this.dismissed.clear();
    this.repairs.clear();
    this.emit();
    this.schedule(0);
  }
  dispose() {
    this.started = false;
    this.deps.runner.dispose();
    this.resetWorkspace();
  }
}
