import type { ToolchainStatus, VideoClipSettings } from '@clipopo/shared';
import { useCallback, useEffect, useState } from 'react';
import type { VideoToolOverrides } from '../../../shared/ipc.js';
import { requireBridge } from './clipopoAppActions.js';

export interface VideoSettingsState {
  readonly settings: VideoClipSettings | null;
  readonly toolOverrides: VideoToolOverrides;
  readonly toolchain: ToolchainStatus | null;
  readonly loading: boolean;
  readonly probing: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly saveSettings: (
    nextSettings: VideoClipSettings,
    nextOverrides: VideoToolOverrides,
  ) => Promise<boolean>;
  readonly reprobeToolchain: () => Promise<void>;
}

export function useVideoSettings(): VideoSettingsState {
  const [settings, setSettings] = useState<VideoClipSettings | null>(null);
  const [toolOverrides, setToolOverrides] = useState<VideoToolOverrides>({});
  const [toolchain, setToolchain] = useState<ToolchainStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reprobeToolchain = useCallback(async (): Promise<void> => {
    setProbing(true);
    try {
      const res = await requireBridge().probeVideoToolchain();
      if (res.ok) {
        setToolchain(res.value);
      } else {
        setError(res.error.message);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '工具链探测失败');
    } finally {
      setProbing(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const bridge = window.clipopoBridge;
    if (!bridge) {
      setLoading(false);
      return undefined;
    }

    void Promise.all([bridge.getVideoSettings(), bridge.probeVideoToolchain()])
      .then(([settingsRes, probeRes]) => {
        if (cancelled) return;
        if (settingsRes.ok) {
          setSettings(settingsRes.value.settings);
          setToolOverrides(settingsRes.value.toolOverrides);
        } else {
          setError(settingsRes.error.message);
        }
        if (probeRes.ok) {
          setToolchain(probeRes.value);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载视频设置失败');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const saveSettings = useCallback(
    async (
      nextSettings: VideoClipSettings,
      nextOverrides: VideoToolOverrides,
    ): Promise<boolean> => {
      setSaving(true);
      setError(null);
      try {
        const res = await requireBridge().updateVideoSettings({
          settings: nextSettings,
          toolOverrides: nextOverrides,
        });
        if (!res.ok) {
          setError(res.error.message);
          return false;
        }
        setSettings(res.value.settings);
        setToolOverrides(res.value.toolOverrides);
        await reprobeToolchain();
        return true;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : '保存视频设置失败');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [reprobeToolchain],
  );

  return {
    settings,
    toolOverrides,
    toolchain,
    loading,
    probing,
    saving,
    error,
    saveSettings,
    reprobeToolchain,
  };
}
