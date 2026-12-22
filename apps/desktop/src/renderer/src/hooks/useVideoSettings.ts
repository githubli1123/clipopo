import type { ToolchainStatus, VideoClipSettings } from '@clipopo/shared';
import { useCallback, useEffect, useState } from 'react';
import type {
  AiProvidersPublicDto,
  AiTestConnectionInput,
  AiTestConnectionResult,
  TranscriptCacheStats,
  VideoToolOverrides,
  VideoUpdateSettingsInput,
} from '../../../shared/ipc.js';
import { requireBridge } from './clipopoAppActions.js';

export interface VideoSettingsState {
  readonly settings: VideoClipSettings | null;
  readonly toolOverrides: VideoToolOverrides;
  readonly proxyUrl: string;
  readonly aiProviders: AiProvidersPublicDto | null;
  readonly toolchain: ToolchainStatus | null;
  readonly transcriptCacheStats: TranscriptCacheStats | null;
  readonly loading: boolean;
  readonly probing: boolean;
  readonly saving: boolean;
  readonly testingKind: 'llm' | 'asr' | null;
  readonly testResults: Readonly<Partial<Record<'llm' | 'asr', AiTestConnectionResult>>>;
  readonly error: string | null;
  readonly saveAllSettings: (input: VideoUpdateSettingsInput) => Promise<boolean>;
  readonly reprobeToolchain: () => Promise<void>;
  readonly testAiConnection: (input: AiTestConnectionInput) => Promise<void>;
  readonly clearTranscriptCache: () => Promise<number | null>;
}

export function useVideoSettings(): VideoSettingsState {
  const [settings, setSettings] = useState<VideoClipSettings | null>(null);
  const [toolOverrides, setToolOverrides] = useState<VideoToolOverrides>({});
  const [proxyUrl, setProxyUrl] = useState('');
  const [aiProviders, setAiProviders] = useState<AiProvidersPublicDto | null>(null);
  const [toolchain, setToolchain] = useState<ToolchainStatus | null>(null);
  const [transcriptCacheStats, setTranscriptCacheStats] = useState<TranscriptCacheStats | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingKind, setTestingKind] = useState<'llm' | 'asr' | null>(null);
  const [testResults, setTestResults] = useState<
    Partial<Record<'llm' | 'asr', AiTestConnectionResult>>
  >({});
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

    void Promise.all([
      bridge.getVideoSettings(),
      bridge.probeVideoToolchain(),
      bridge.getTranscriptCacheStats(),
    ])
      .then(([settingsRes, probeRes, cacheRes]) => {
        if (cancelled) return;
        if (settingsRes.ok) {
          setSettings(settingsRes.value.settings);
          setToolOverrides(settingsRes.value.toolOverrides);
          setProxyUrl(settingsRes.value.proxyUrl);
          setAiProviders(settingsRes.value.aiProviders);
        } else {
          setError(settingsRes.error.message);
        }
        if (probeRes.ok) {
          setToolchain(probeRes.value);
        }
        if (cacheRes.ok) {
          setTranscriptCacheStats(cacheRes.value);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载设置失败');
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

  const saveAllSettings = useCallback(
    async (input: VideoUpdateSettingsInput): Promise<boolean> => {
      setSaving(true);
      setError(null);
      try {
        const res = await requireBridge().updateVideoSettings(input);
        if (!res.ok) {
          setError(res.error.message);
          return false;
        }
        setSettings(res.value.settings);
        setToolOverrides(res.value.toolOverrides);
        setProxyUrl(res.value.proxyUrl);
        setAiProviders(res.value.aiProviders);
        if (input.toolOverrides) {
          await reprobeToolchain();
        }
        return true;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : '保存设置失败');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [reprobeToolchain],
  );

  const testAiConnection = useCallback(async (input: AiTestConnectionInput): Promise<void> => {
    const { kind } = input;
    setTestingKind(kind);
    try {
      const res = await requireBridge().testAiConnection(input);
      if (res.ok) {
        setTestResults((prev) => ({ ...prev, [kind]: res.value }));
      } else {
        setTestResults((prev) => ({
          ...prev,
          [kind]: { ok: false, message: res.error.message, latencyMs: 0 },
        }));
      }
    } catch (err: unknown) {
      setTestResults((prev) => ({
        ...prev,
        [kind]: {
          ok: false,
          message: err instanceof Error ? err.message : '连接测试失败',
          latencyMs: 0,
        },
      }));
    } finally {
      setTestingKind(null);
    }
  }, []);

  const clearTranscriptCache = useCallback(async (): Promise<number | null> => {
    setError(null);
    try {
      const res = await requireBridge().clearTranscriptCache();
      if (!res.ok) {
        setError(res.error.message);
        return null;
      }
      setTranscriptCacheStats({ count: 0, totalBytes: 0 });
      return res.value.removedCount;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '清空字幕缓存失败');
      return null;
    }
  }, []);

  return {
    settings,
    toolOverrides,
    proxyUrl,
    aiProviders,
    toolchain,
    transcriptCacheStats,
    loading,
    probing,
    saving,
    testingKind,
    testResults,
    error,
    saveAllSettings,
    reprobeToolchain,
    testAiConnection,
    clearTranscriptCache,
  };
}
