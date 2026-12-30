import type { LoggerPort } from '@clipopo/core';
import { isAppError, throwAppError, type ClaimedClipJob, type ClipJobLease } from '@clipopo/shared';
import type { LocalStore } from '../db/local-store.js';
import type { ClipJobAccount } from '../sync/clip-jobs-client.js';
import type { SyncEngine } from '../sync/sync-engine.js';
import { executeArticle, type ArticleDeps } from './execute-article.js';

interface DesktopDeps extends ArticleDeps {
  localStore: LocalStore;
  syncEngine: Pick<SyncEngine, 'syncNow'>;
  logger: LoggerPort;
  preventSleep: () => () => void;
  onChange: () => void;
}

export class DesktopRunner {
  private workspace?: AbortController;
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
    const session = this.deps.localStore.getAuthSession();
    if (!session) return;
    this.workspace = new AbortController();
    const signal = AbortSignal.any([this.workspace.signal, this.deps.localStore.workspaceSignal]);
    const account = { session, signal };
    let enabled = false;
    const beat = async () => {
      enabled = (await this.deps.client.heartbeat(account)).runnerEnabled === true;
    };
    this.loop(account, 20_000, beat);
    this.loop(account, 3000, async () => {
      if (!enabled || this.active) return;
      const claimed = await this.deps.client.claim(account);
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

  private watchLease(account: ClipJobAccount, lease: ClipJobLease, stop: AbortController) {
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

  private async run(scope: ClipJobAccount, claimed: ClaimedClipJob) {
    const stop = new AbortController();
    this.active = { id: claimed.job.id, stop };
    const account = {
      session: scope.session,
      signal: AbortSignal.any([scope.signal, stop.signal]),
    };
    const { localStore, syncEngine, onChange } = this.deps;
    try {
      this.watchLease(account, claimed.lease, stop);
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
      this.active = undefined;
      if (!scope.signal.aborted) onChange();
    }
  }
}
