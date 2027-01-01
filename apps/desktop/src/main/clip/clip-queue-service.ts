import { workspaceKey } from '../db/workspace.js';
import { isServerVideoNote } from '../../shared/clip-urls.js';
import {
  classifyClipUrl,
  throwAppError,
  type ClipJobDto,
  type SubmitClipJob,
} from '@clipopo/shared';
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
import { VideoPlayback, type AnalysisSource } from '../video/job-playback.js';
import {
  resolveBookmarks,
  readJobFeed,
  recordJobFailure,
  syncFeedDocuments,
} from './clip-job-feed.js';
import { projectCompletion, projectTask, archiveEmbedded, sameTaskDisplay } from './clip-task.js';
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
  private readonly playback: VideoPlayback;
  private readonly tasks = new Map<string, ClipTaskDto>();
  private readonly submitted = new Map<string, SubmitClipJob>();
  private readonly dismissed = new Set<string>();
  private timer?: NodeJS.Timeout;
  private polling?: AbortController;
  private head?: string;
  private wakePending = false;
  private started = false;
  private lastError?: string;

  constructor(private readonly deps: ClipQueueDeps) {
    this.playback = new VideoPlayback(deps.localStore, deps.repair.casStore);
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
    const feed = await readJobFeed(this.deps.client, account, this.head, active);
    account.signal.throwIfAborted();
    const finished = await syncFeedDocuments(
      this.deps.localStore,
      account,
      feed.jobs,
      this.tasks,
      this.playback,
      () => this.pull(account),
    );
    account.signal.throwIfAborted();
    const events: Omit<ClipQueueUpdateEvent, 'tasks'>[] = [];
    let changed = false;
    for (const job of feed.jobs.values()) {
      if (
        this.dismissed.has(job.id) ||
        (job.status === 'failed' &&
          this.deps.localStore.getKv(workspaceKey('dismissed-clip:' + job.id, account.session)) ===
            job.updatedAt)
      )
        continue;
      const previous = this.tasks.get(job.id);
      const verification = this.deps.runner.verificationFor(job);
      const current = projectTask(job, this.deps.localStore, verification);
      if (!current) {
        const completed = finished.get(job.id)?.job;
        const doc = completed && this.deps.localStore.getDocument(completed.docId);
        if (completed && doc && !doc.deletedAt) {
          events.push({ completed: projectCompletion(completed, doc) });
          if (this.submitted.has(job.id) && doc.kind === 'article_clip')
            archiveEmbedded(doc, this.deps.onEmbeddedVideo);
        }
        this.submitted.delete(job.id);
        if (this.tasks.delete(job.id)) changed = true;
        continue;
      }
      if (sameTaskDisplay(previous, current)) continue;
      if (current.status === 'failed') await recordJobFailure(this.deps.repair, account, job);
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
    if (events.length) for (const event of events) this.emit(event);
    else if (changed) this.emit();
  }

  async pull(account: ClipJobAccount, resultId?: string, source?: AnalysisSource) {
    account.signal.throwIfAborted();
    const result = await this.deps.syncEngine.syncNow('clip_jobs');
    account.signal.throwIfAborted();
    if (result.status !== 'ok')
      throwAppError(
        result.errorCode ?? 'STORAGE_IO_ERROR',
        result.error ?? '无法同步剪藏文档，请重新同步。',
      );
    if (resultId && !this.deps.localStore.getCloudDocument(resultId))
      throwAppError('STORAGE_IO_ERROR', '分析完成，文档尚未同步到本机。');
    if (resultId) await this.playback.link(account, resultId, source);
  }

  async trackAnalysis(job: ClipJobDto, source?: AnalysisSource) {
    const account = this.account();
    if (account.session.user.id !== job.userId) throwAppError('FORBIDDEN', '账号已切换。');
    this.dismissed.delete(job.id);
    const task = projectTask(job);
    this.playback.remember(account, job, source);
    if (job.status === 'completed') {
      await this.pull(account, job.docId, source);
      account.signal.throwIfAborted();
      this.playback.forget(account, job);
      return;
    }
    if (task) this.tasks.set(job.id, task);
    this.emit();
    this.wake();
  }

  private async submit(account: ClipJobAccount, input: SubmitClipJob, allowVideo = false) {
    if (!allowVideo && classifyClipUrl(input.url).kind !== 'article')
      throwAppError('INVALID_INPUT', '独立视频请使用视频笔记入口。');
    const result = await this.deps.client.submit(account, {
      ...input,
      targetDeviceId: account.session.device.id,
    });
    account.signal.throwIfAborted();
    if (result.code === 'DUPLICATE_BOOKMARK') return { docId: result.docId, url: input.url };
    const { localStore, runner } = this.deps;
    const task = projectTask(result.job, localStore, runner.verificationFor(result.job));
    if (!task) throwAppError('CONFLICT', '该任务已经结束，请刷新列表。');
    this.schedule(500);
    if (this.tasks.has(task.id)) return { task, known: true };
    this.submitted.set(task.id, input);
    this.tasks.set(task.id, task);
    this.emit();
    return { task, known: false };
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
        if (!result.task) duplicates.push(result);
        else if (result.known) skippedDuplicates++;
        else enqueued.push(result.task);
      } catch (reason) {
        account.signal.throwIfAborted();
        failed.push({ url, error: reason instanceof Error ? reason.message : '提交失败' });
      }
    }
    const ready = await resolveBookmarks(
      this.deps.localStore,
      () => this.pull(account),
      account,
      duplicates,
      failed,
    );
    return { enqueued, skippedDuplicates, duplicates: ready, ...(failed.length ? { failed } : {}) };
  }

  async enqueueReparse(input: ClipReparseInput) {
    const account = this.account();
    const doc = this.deps.localStore.getCloudDocument(input.docId);
    if (!doc || doc.deletedAt) throwAppError('NOT_FOUND', '文档不存在');
    const video = input.mode === 'full' && isServerVideoNote(doc);
    if (doc.kind !== 'article_clip' && !video)
      throwAppError('INVALID_INPUT', '该文档不支持此采集方式');
    if (input.mode === 'repair_media') return this.repairs.start(doc);
    if (!doc.sourceUrl) throwAppError('INVALID_INPUT', '当前文档缺少来源网址，无法重新采集');
    const request: SubmitClipJob = {
      url: doc.sourceUrl,
      targetRunner: 'desktop',
      ...(input.targetMode === 'copy'
        ? { saveAsNew: true, folderPath: doc.folderPath }
        : { overwriteDocId: doc.id }),
    };
    const result = await this.submit(account, request, video || doc.clipRule === 'restricted_stub');
    if (!result.task) return null;
    return !result.known || result.task.stage === 'waiting_user' ? result.task : null;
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
      this.playback.forget(account, result);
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
    if (task.credits || task.analysis) throwAppError('CONFLICT', '请从原分析请求重试这一步。');
    if (task.reparseMode === 'repair_media' && task.docId) {
      const next = await this.enqueueReparse({
        docId: task.docId,
        mode: 'repair_media',
        targetMode: 'overwrite',
      });
      this.dismissTask(id);
      return next;
    }
    const input: SubmitClipJob = {
      url: task.url,
      targetRunner: 'desktop',
      ...(task.docId ? { overwriteDocId: task.docId } : this.submitted.get(id)),
    };
    const result = await this.submit(this.account(), input, task.video);
    if (!result.task)
      throwAppError('CONFLICT', '该链接已收藏。请从采集窗口重新提交并选择如何保存。');
    this.dismissTask(id);
    return result.known ? null : result.task;
  }

  dismissTask(id: string) {
    const task = this.tasks.get(id);
    if (task?.status === 'failed') {
      this.deps.localStore.setKv(
        workspaceKey('dismissed-clip:' + id, this.account().session),
        task.updatedAt,
      );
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
