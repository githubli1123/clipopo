import { useCallback, useEffect, useState } from 'react';
import type { AppUpdateInstallStage, AppUpdateStatusDto } from '../../../shared/ipc.js';

export type HeaderUpdatePhase = 'downloading' | 'verifying' | 'extracting' | 'ready' | 'installing';

export interface HeaderUpdateView {
  readonly phase: HeaderUpdatePhase;
  readonly version: string;
  readonly notes: string | null;
  readonly progress: number | null;
  readonly transferredBytes: number | null;
  readonly totalBytes: number | null;
  readonly installStage: AppUpdateInstallStage | null;
  readonly canAutoInstall: boolean;
}

export interface UseAppUpdateResult {
  readonly updateView: HeaderUpdateView | null;
  readonly applyingUpdate: boolean;
  readonly applyUpdate: () => Promise<void>;
}

const VISIBLE_PHASES = new Set<string>([
  'downloading',
  'verifying',
  'extracting',
  'ready',
  'installing',
]);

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
        } else if (next.status === 'ready' || next.status === 'idle' || next.status === 'error') {
          setApplyingUpdate(false);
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

  const updateView: HeaderUpdateView | null =
    status && VISIBLE_PHASES.has(status.status) && status.availableVersion
      ? {
          phase: status.status as HeaderUpdatePhase,
          version: status.availableVersion,
          notes: status.notes,
          progress: status.progress,
          transferredBytes: status.transferredBytes,
          totalBytes: status.totalBytes,
          installStage: status.installStage,
          canAutoInstall: status.canAutoInstall,
        }
      : null;

  return {
    updateView,
    applyingUpdate,
    applyUpdate,
  };
}
