import {
  DEFAULT_VIDEO_SAFETY_VALVES,
  type ExternalToolName,
  type ToolchainSource,
  type ToolProbeStatus,
  type VideoPreset,
  type VideoQualityCap,
} from '@clipopo/shared';
import { RefreshCw } from 'lucide-react';
import { useState, type JSX } from 'react';
import type { VideoToolOverrides } from '../../../shared/ipc.js';
import { useVideoSettings } from '../hooks/useVideoSettings.js';

const inputStyle = {
  padding: '6px 9px',
  borderRadius: 8,
  border: '1px solid var(--border)',
  background: 'var(--bg)',
  fontSize: 12,
} as const;

const SOURCE_LABELS: Readonly<Record<ToolchainSource, string>> = {
  override: '手动指定',
  user_data: '热更新目录',
  bundled: '随包内置',
  path: '系统 PATH',
  missing: '未检测到',
};

const TOOL_ITEMS: ReadonlyArray<{ readonly key: ExternalToolName; readonly label: string }> = [
  { key: 'ffmpeg', label: 'ffmpeg' },
  { key: 'ffprobe', label: 'ffprobe' },
  { key: 'yt-dlp', label: 'yt-dlp' },
  { key: 'js-runtime', label: 'JS 运行时 (deno/qjs/node)' },
];

export function VideoSettingsTab(): JSX.Element {
  const {
    settings,
    toolOverrides,
    toolchain,
    loading,
    probing,
    saving,
    error,
    saveSettings,
    reprobeToolchain,
  } = useVideoSettings();

  const [draftPreset, setDraftPreset] = useState<VideoPreset | null>(null);
  const [draftQuality, setDraftQuality] = useState<VideoQualityCap | null>(null);
  const [draftOverrides, setDraftOverrides] = useState<VideoToolOverrides | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  if (loading) {
    return <div style={{ color: 'var(--muted)' }}>正在检测视频设置与本地工具链...</div>;
  }

  const effectiveSettings = settings ?? {
    preset: 'lightweight' as const,
    noteStyle: 'concise' as const,
    safetyValves: { ...DEFAULT_VIDEO_SAFETY_VALVES },
  };
  const preset = draftPreset ?? effectiveSettings.preset;
  const qualityCap = draftQuality ?? effectiveSettings.safetyValves.qualityCap;
  const overrides = draftOverrides ?? toolOverrides;

  const probeByTool: Readonly<Record<ExternalToolName, ToolProbeStatus | undefined>> = {
    ffmpeg: toolchain?.ffmpeg,
    ffprobe: toolchain?.ffprobe,
    'yt-dlp': toolchain?.ytdlp,
    'js-runtime': toolchain?.jsRuntime,
  };

  async function handleSave(): Promise<void> {
    setSavedNotice(false);
    const ok = await saveSettings(
      {
        ...effectiveSettings,
        preset,
        safetyValves: {
          ...effectiveSettings.safetyValves,
          qualityCap,
        },
      },
      overrides,
    );
    if (ok) {
      setDraftPreset(null);
      setDraftQuality(null);
      setDraftOverrides(null);
      setSavedNotice(true);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={{ fontWeight: 600 }}>默认视频处理预设</span>
        <select
          value={preset}
          onChange={(e) => {
            setDraftPreset(e.target.value as VideoPreset);
            setSavedNotice(false);
          }}
          style={inputStyle}
        >
          <option value="lightweight">轻量速存（默认：封面 + 元数据 + 现成字幕）</option>
          <option value="notes_only">笔记提取（提取字幕/转写与关键帧，阅后清原片）</option>
          <option value="full_archive">完整归档（下载原片至本地 CAS + 笔记与关键帧）</option>
        </select>
      </label>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={{ fontWeight: 600 }}>画质上限（防爆保护，优先 H.264）</span>
        <select
          value={qualityCap}
          onChange={(e) => {
            setDraftQuality(e.target.value as VideoQualityCap);
            setSavedNotice(false);
          }}
          style={inputStyle}
        >
          <option value="720p">720p（省空间）</option>
          <option value="1080p">1080p（推荐默认）</option>
          <option value="best">原画（不限分辨率）</option>
        </select>
      </label>

      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 8,
          }}
        >
          <span style={{ fontWeight: 600 }}>本地工具链状态</span>
          <button
            type="button"
            className="pill-btn"
            disabled={probing}
            onClick={() => void reprobeToolchain()}
          >
            <RefreshCw size={12} />
            <span>{probing ? '检测中...' : '重新检测'}</span>
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {TOOL_ITEMS.map(({ key, label }) => {
            const status = probeByTool[key];
            const ready = status?.ready ?? false;
            return (
              <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <span style={{ fontWeight: 500 }}>{label}</span>
                  <span
                    style={{
                      fontSize: 11,
                      color: ready ? 'var(--accent)' : 'var(--muted)',
                    }}
                  >
                    {ready
                      ? `已就绪 · ${SOURCE_LABELS[status?.source ?? 'path']}`
                      : '未检测到（导入本地视频仍可降级运行）'}
                  </span>
                </div>
                <input
                  type="text"
                  value={overrides[key] ?? ''}
                  onChange={(e) => {
                    setDraftOverrides({ ...overrides, [key]: e.target.value });
                    setSavedNotice(false);
                  }}
                  placeholder={`可选：手动指定 ${key} 可执行文件路径`}
                  style={inputStyle}
                />
              </div>
            );
          })}
        </div>
      </div>

      {error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{error}</div>}
      {savedNotice && <div style={{ color: 'var(--accent)', fontSize: 12 }}>已保存并重新检测</div>}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button
          type="button"
          className="primary-btn"
          disabled={saving}
          onClick={() => void handleSave()}
        >
          {saving ? '保存中...' : '保存视频设置'}
        </button>
      </div>
    </div>
  );
}
