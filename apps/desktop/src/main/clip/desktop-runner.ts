import type { LoggerPort } from '@clipopo/core';
import {
  isAppError,
  throwAppError,
  type ClaimedClipJob,
  type ClipJobDto,
  type ClipJobLease,
} from '@clipopo/shared';
import type { LocalStore } from '../db/local-store.js';
import type { ClipJobAccount } from '../sync/clip-jobs-client.js';
import type { SyncEngine } from '../sync/sync-engine.js';
import { isSafeExternalUrl } from './capturer-security.js';
import { executeArticle, type ArticleDeps } from './execute-article.js';

interface DesktopDeps extends ArticleDeps {
  localStore: LocalStore;
  syncEngine: Pick<SyncEngine, 'syncNow'>;
  logger: LoggerPort;
  openVerification: (url: string) => void;
  preventSleep: () => () => void;
  onChange: () => void;
}

export class DesktopRunner {
  private workspace?: AbortController;
  private account?: ClipJobAccount;
  private pendingClaim?: Promise<ClaimedClipJob | null>;
  private takingOver = false;
  private verification?: {
    lease: ClipJobLease;
    url: string;
    proceed: () => void;
    account: ClipJobAccount;
  };
  private cleanup?: NodeJS.Timeout;
  private active?: { id: string; stop: AbortController };

  constructor(private readonly deps: DesktopDeps) {}

  start() {
    void this.deps.failures.sweep();
    this.cleanup = setInterval(() => void this.deps.failures.sweep(), 60_000);
    this.cleanup.unref();
    this.resetWorkspace();
  }
  dispose() {
    this.workspace?.abort();
    clearInterval(this.cleanup);
  }
  resetWorkspace() {
    this.workspace?.abort();
    this.account = undefined;
    const session = this.deps.localStore.getAuthSession();
    if (!session) return;
    this.workspace = new AbortController();
    const signal = AbortSignal.any([this.workspace.signal, this.deps.localStore.workspaceSignal]);
    const account = { session, signal };
    this.account = account;
    let enabled = false;
    const beat = async () => {
      enabled = (await this.deps.client.heartbeat(account)).runnerEnabled === true;
    };
    this.loop(account, 20_000, beat);
    this.loop(account, 3000, async () => {
      if (!enabled || this.active || this.pendingClaim || this.takingOver) return;
      this.pendingClaim = this.deps.client.claim(account);
      let claimed;
      try {
        claimed = await this.pendingClaim;
      } finally {
        this.pendingClaim = undefined;
      }
      if (!claimed || signal.aborted) return;
      await this.run(account, claimed);
    });
  }
  private loop(account: ClipJobAccount, interval: number, work: () => Promise<void>) {
    let timer: NodeJS.Timeout;
    const { signal } = account;
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    const tick = async () => {
      try {
        await work();
      } catch (error) {
        if (signal.aborted) return;
        this.deps.logger.warn('desktop runner request failed', { error });
        if (isAppError(error) && error.code === 'UNAUTHORIZED') {
          this.workspace?.abort();
          return;
        }
      }
      if (!signal.aborted) {
        timer = setTimeout(() => void tick(), interval);
        timer.unref();
      }
    };
    void tick();
  }

  cancel(id: string) {
    if (this.active?.id === id) this.active.stop.abort();
  }

  verificationFor(job: ClipJobDto) {
    const pending = this.verification;
    if (!pending || pending.lease.jobId !== job.id) return;
    if (
      job.status === 'capturing' &&
      job.lease.ownerId === pending.lease.ownerId &&
      job.lease.expiresAt === pending.lease.expiresAt
    )
      return pending.lease.expiresAt;
    if (job.status === 'canceled' || job.status === 'failed' || job.status === 'completed')
      this.cancel(job.id);
    return;
  }

  async takeover(id: string) {
    const scope = this.account;
    if (!scope || scope.signal.aborted) throwAppError('UNAUTHORIZED', '请先登录。');
    if (this.verification?.lease.jobId === id) {
      if (
        this.verification.account.signal.aborted ||
        Date.parse(this.verification.lease.expiresAt) <= Date.now()
      )
        throwAppError('CONFLICT', '接管已结束，请刷新任务。');
      this.deps.openVerification(this.verification.url);
      return;
    }
    if (this.pendingClaim) {
      await this.pendingClaim;
      scope.signal.throwIfAborted();
    }
    if (this.active || this.takingOver)
      throwAppError('CONFLICT', '这台电脑正在接单或采集，请稍后再接管。');
    this.takingOver = true;
    try {
      const claimed = await this.deps.client.takeover(scope, id);
      scope.signal.throwIfAborted();
      if (!isSafeExternalUrl(claimed.job.url))
        throwAppError('INVALID_INPUT', '无法打开这个来源链接。');
      this.deps.openVerification(claimed.job.url);
      void this.run(scope, claimed, true).catch((error: unknown) => {
        if (!scope.signal.aborted) this.deps.logger.warn('desktop verification failed', { error });
      });
    } finally {
      this.takingOver = false;
      this.deps.onChange();
    }
  }

  async resume(id: string) {
    const pending = this.verification;
    if (!pending || pending.lease.jobId !== id)
      throwAppError('CONFLICT', '接管已结束，请刷新任务。');
    const job = await this.deps.client.get(pending.account, id);
    pending.account.signal.throwIfAborted();
    if (
      this.verification !== pending ||
      !this.verificationFor(job) ||
      Date.parse(pending.lease.expiresAt) <= Date.now()
    ) {
      if (this.verification === pending) this.cancel(id);
      throwAppError('CONFLICT', '任务已到期或已移交，请重新查看任务。');
    }
    this.verification = undefined;
    pending.proceed();
  }

  private watchLease(
    account: ClipJobAccount,
    lease: ClipJobLease,
    stop: AbortController,
    manual: boolean,
  ) {
    let renewal: NodeJS.Timeout;
    let expired: NodeJS.Timeout;
    const watch = (current: ClipJobLease) => {
      clearTimeout(expired);
      const remaining = Date.parse(current.expiresAt) - Date.now();
      if (remaining <= 0) {
        stop.abort();
        return;
      }
      expired = setTimeout(() => stop.abort(), remaining);
      expired.unref();
      if (manual) return;
      renewal = setTimeout(
        () => {
          void this.deps.client
            .renew(account, current)
            .then((next) => {
              if (!account.signal.aborted) watch(next);
            })
            .catch((error: unknown) => {
              if (!account.signal.aborted)
                this.deps.logger.warn('desktop lease renewal failed', { error });
              stop.abort();
            });
        },
        Math.min(20_000, remaining / 2),
      );
      renewal.unref();
    };
    account.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(renewal);
        clearTimeout(expired);
      },
      { once: true },
    );
    watch(lease);
  }

  private async run(scope: ClipJobAccount, claimed: ClaimedClipJob, manual = false) {
    const stop = new AbortController();
    this.active = { id: claimed.job.id, stop };
    const account = {
      session: scope.session,
      signal: AbortSignal.any([scope.signal, stop.signal]),
    };
    const { localStore, syncEngine, onChange } = this.deps;
    try {
      this.watchLease(account, claimed.lease, stop, manual);
      if (account.signal.aborted) return;
      if (manual) {
        const ready = Promise.withResolvers<void>();
        this.verification = {
          lease: claimed.lease,
          url: claimed.job.url,
          proceed: ready.resolve,
          account,
        };
        account.signal.addEventListener('abort', () => ready.resolve(), { once: true });
        onChange();
        await ready.promise;
        if (account.signal.aborted) return;
      }
      onChange();
      if (localStore.getKv('runner_prevent_sleep') === 'true') {
        const release = this.deps.preventSleep();
        account.signal.addEventListener('abort', release, { once: true });
      }
      const result = await executeArticle(this.deps, account, claimed);
      stop.abort();
      if (result && !scope.signal.aborted) {
        const summary = await syncEngine.syncNow('desktop_runner');
        scope.signal.throwIfAborted();
        if (summary.status !== 'ok' && !localStore.getCloudDocument(result.docId))
          throwAppError(
            summary.errorCode ?? 'STORAGE_IO_ERROR',
            summary.error ?? '文档尚未同步到本机。',
          );
        for (const item of result.mappings)
          localStore.rememberLocalMedia(result.docId, item.id, item.sourceUrl, item.hash);
      }
    } finally {
      stop.abort();
      this.verification = undefined;
      this.active = undefined;
      if (!scope.signal.aborted) onChange();
    }
  }
}
