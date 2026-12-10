import type { EffectiveSyncPolicy, ResultEnvelope } from '@clipopo/shared';
import type {
  ClipopoDesktopBridge,
  DesktopSettingsDto,
  SyncRunSummaryDto,
} from '../../../shared/ipc.js';

export function toErrorMessage(error: unknown, fallback = '操作失败'): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return fallback;
}

export async function runGuarded<T>(
  fn: () => Promise<T>,
  onError: (message: string) => void,
  fallback: T,
): Promise<T> {
  try {
    return await fn();
  } catch (error: unknown) {
    onError(toErrorMessage(error));
    return fallback;
  }
}

export function runEnvelopeBoolAction<T>(
  action: () => Promise<ResultEnvelope<T>>,
  onSuccess: (value: T) => Promise<void> | void,
  showToast: (message: string) => void,
): Promise<boolean> {
  return runGuarded(
    async () => {
      const res = await action();
      if (!res.ok) {
        showToast(res.error.message);
        return false;
      }
      await onSuccess(res.value);
      return true;
    },
    showToast,
    false,
  );
}

export async function executeSetDefaultSyncPolicy(deps: {
  readonly bridge: ClipopoDesktopBridge;
  readonly policy: EffectiveSyncPolicy;
  readonly setSettings: (settings: DesktopSettingsDto) => void;
  readonly refreshAll: () => Promise<void>;
  readonly showToast: (message: string) => void;
}): Promise<void> {
  await runGuarded(
    async () => {
      const res = await deps.bridge.setDefaultSyncPolicy(deps.policy);
      if (!res.ok) {
        deps.showToast(res.error.message);
        return;
      }
      deps.setSettings(res.value);
      await deps.refreshAll();
      deps.showToast(`默认同步策略已更新为 ${deps.policy}`);
    },
    deps.showToast,
    undefined,
  );
}

export async function executeLogout(deps: {
  readonly bridge: ClipopoDesktopBridge;
  readonly refreshAll: () => Promise<void>;
  readonly showToast: (message: string) => void;
}): Promise<void> {
  await runGuarded(
    async () => {
      const res = await deps.bridge.logout();
      if (!res.ok) {
        deps.showToast(res.error.message);
        return;
      }
      await deps.refreshAll();
      deps.showToast('已退出云端账号');
    },
    deps.showToast,
    undefined,
  );
}

export function formatSyncSummaryToast(summary: SyncRunSummaryDto): string {
  if (summary.status === 'unauthenticated') {
    return summary.error ?? '请先登录云端账号再同步';
  }
  if (summary.status === 'error') {
    return `同步失败：${summary.error ?? '未知错误'}`;
  }
  return `同步完成：上传 ${summary.synced}，拉取 ${summary.pulled}，冲突 ${summary.conflicts}`;
}
