import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunnerChange, RunnerSettings } from '../../../shared/ipc.js';
import { requireBridge, toErrorMessage } from './clipopoAppActions.js';

export function useRunnerSettings(deviceId: string) {
  const [settings, setSettings] = useState<RunnerSettings>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef({ index: 0 });
  const saving = useRef(false);
  const refresh = useCallback(
    async (change?: RunnerChange) => {
      if (saving.current) return false;
      const id = ++request.current.index;
      if (change) {
        saving.current = true;
        setBusy(true);
      }
      let saved = false;
      try {
        const bridge = requireBridge();
        if (change) {
          const result = await bridge.updateRunner(deviceId, change);
          if (!result.ok) throw Error(result.error.message);
          saved = true;
        }
        if (id !== request.current.index) return false;
        const result = await bridge.runnerSettings();
        if (!result.ok) throw Error(result.error.message);
        if (result.value.currentDeviceId !== deviceId) throw Error('账号已切换，请重新打开设置。');
        if (id !== request.current.index) return false;
        setSettings(result.value);
        setError('');
        return true;
      } catch (reason) {
        if (id === request.current.index)
          setError((saved ? '操作已保存，刷新失败。' : '') + toErrorMessage(reason));
        return saved;
      } finally {
        if (change) {
          saving.current = false;
          setBusy(false);
        }
      }
    },
    [deviceId],
  );
  useEffect(() => {
    const current = request.current;
    let stopped = false;
    let timer: number;
    const poll = async () => {
      await refresh();
      if (!stopped) timer = window.setTimeout(() => void poll(), 20000);
    };
    void poll();
    return () => {
      stopped = true;
      current.index++;
      window.clearTimeout(timer);
    };
  }, [refresh]);
  return { settings, busy, error, refresh };
}
