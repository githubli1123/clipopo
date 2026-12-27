import { useCallback, useEffect, useState } from 'react';
import type { AppUpdateStatusDto } from '../../../shared/ipc.js';

export interface ReadyUpdateView {
  readonly version: string;
  readonly notes: string | null;
  readonly canAutoInstall: boolean;
}

export interface UseAppUpdateResult {
  readonly readyUpdate: ReadyUpdateView | null;
  readonly applyingUpdate: boolean;
  readonly applyUpdate: () => Promise<void>;
}

export function useAppUpdate(showToast: (message: string) => void): UseAppUpdateResult {
  const [status, setStatus] = useState<AppUpdateStatusDto | null>(null);
  const [applyingUpdate, setApplyingUpdate] = useState(false);

  useEffect(() => {
    const bridge = window.clipopoBridge;
    if (!bridge?.getAppUpdateStatus) {
      return undefined;
    }

    let cancelled = false;
    void bridge
      .getAppUpdateStatus()
      .then((res) => {
        if (!cancelled && res.ok) {
          setStatus(res.value);
        }
      })
      .catch(() => undefined);

    const unsubscribe = bridge.onAppUpdateStatus?.((next) => {
      if (!cancelled) {
        setStatus(next);
        if (next.status === 'installing') {
          setApplyingUpdate(true);
        }
      }
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const applyUpdate = useCallback(async () => {
    const bridge = window.clipopoBridge;
    if (!bridge?.applyAppUpdate) {
      return;
    }
    setApplyingUpdate(true);
    try {
      const res = await bridge.applyAppUpdate();
      if (!res.ok) {
        setApplyingUpdate(false);
        showToast(res.error.message);
        return;
      }
      if (res.value.action === 'opened_folder') {
        setApplyingUpdate(false);
        showToast(res.value.message ?? '已打开新版文件夹，请手动替换覆盖。');
      }
    } catch (error: unknown) {
      setApplyingUpdate(false);
      showToast(error instanceof Error ? error.message : '更新启动失败');
    }
  }, [showToast]);

  const readyUpdate: ReadyUpdateView | null =
    status &&
    (status.status === 'ready' || status.status === 'installing') &&
    status.availableVersion
      ? {
          version: status.availableVersion,
          notes: status.notes,
          canAutoInstall: status.canAutoInstall,
        }
      : null;

  return {
    readyUpdate,
    applyingUpdate,
    applyUpdate,
  };
}
