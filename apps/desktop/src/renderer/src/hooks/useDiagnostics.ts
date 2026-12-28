import type { ClipTraceRecord } from '@clipopo/shared';
import { useCallback, useEffect, useState } from 'react';
import type { DiagnosticsClearResult, DiagnosticsStatusDto } from '../../../shared/ipc.js';

export interface DiagnosticsSettingsState {
  readonly status: DiagnosticsStatusDto | null;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly refresh: () => Promise<void>;
  readonly setUploadEnabled: (enabled: boolean) => Promise<void>;
  readonly openRootDir: () => Promise<void>;
  readonly clearAll: () => Promise<DiagnosticsClearResult | null>;
}

export function useDiagnosticsSettings(): DiagnosticsSettingsState {
  const [status, setStatus] = useState<DiagnosticsStatusDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.clipopoBridge : undefined;
    if (!bridge?.getDiagnosticsStatus) {
      setLoading(false);
      return;
    }
    try {
      const res = await bridge.getDiagnosticsStatus();
      if (res.ok) {
        setStatus(res.value);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setUploadEnabled = useCallback(async (uploadEnabled: boolean) => {
    const bridge = typeof window !== 'undefined' ? window.clipopoBridge : undefined;
    if (!bridge?.setDiagnosticsUpload) return;
    setBusy(true);
    try {
      const res = await bridge.setDiagnosticsUpload({ uploadEnabled });
      if (res.ok) setStatus(res.value);
    } finally {
      setBusy(false);
    }
  }, []);

  const openRootDir = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.clipopoBridge : undefined;
    if (!bridge?.openDiagnosticsDir) return;
    await bridge.openDiagnosticsDir();
  }, []);

  const clearAll = useCallback(async (): Promise<DiagnosticsClearResult | null> => {
    const bridge = typeof window !== 'undefined' ? window.clipopoBridge : undefined;
    if (!bridge?.clearDiagnostics) return null;
    setBusy(true);
    try {
      const res = await bridge.clearDiagnostics();
      await refresh();
      return res.ok ? res.value : null;
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  return { status, loading, busy, refresh, setUploadEnabled, openRootDir, clearAll };
}

export interface TargetDiagnosticTraceState {
  readonly trace: ClipTraceRecord | null;
  readonly loading: boolean;
  readonly openFolder: () => Promise<void>;
}

export function useTargetDiagnosticTrace(query: {
  readonly taskId?: string | null;
  readonly documentId?: string | null;
  readonly enabled?: boolean;
  readonly refreshKey?: string | number | null;
}): TargetDiagnosticTraceState {
  const { taskId, documentId, enabled = true, refreshKey } = query;
  const [trace, setTrace] = useState<ClipTraceRecord | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!enabled || (!taskId && !documentId)) {
      setTrace(null);
      setLoading(false);
      return undefined;
    }
    const bridge = typeof window !== 'undefined' ? window.clipopoBridge : undefined;
    if (!bridge?.getDiagnosticTrace) {
      setTrace(null);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    void bridge
      .getDiagnosticTrace({
        ...(taskId ? { taskId } : {}),
        ...(documentId ? { documentId } : {}),
      })
      .then((res) => {
        if (!cancelled) {
          setTrace(res.ok ? res.value : null);
        }
      })
      .catch(() => {
        if (!cancelled) setTrace(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, documentId, enabled, refreshKey]);

  const openFolder = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.clipopoBridge : undefined;
    if (!bridge?.openDiagnosticsDir) return;
    await bridge.openDiagnosticsDir({
      ...(trace?.traceId ? { traceId: trace.traceId } : {}),
      ...(taskId ? { taskId } : {}),
      ...(documentId ? { documentId } : {}),
    });
  }, [trace?.traceId, taskId, documentId]);

  return { trace, loading, openFolder };
}
