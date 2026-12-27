import type { ExternalToolName, ToolchainSource, ToolProbeStatus } from '@clipopo/shared';
import { RefreshCw } from 'lucide-react';
import { useState, type JSX } from 'react';
import type { VideoToolOverrides } from '../../../../shared/ipc.js';
import type { VideoSettingsState } from '../../hooks/useVideoSettings.js';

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
  { key: 'js-runtime', label: 'JS 运行时 (deno / qjs / node)' },
];

export function ToolchainSettingsSection(props: {
  readonly state: VideoSettingsState;
}): JSX.Element {
  const { state } = props;
  const [draftOverrides, setDraftOverrides] = useState<VideoToolOverrides | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  if (state.loading) {
    return <div style={{ color: 'var(--muted)', fontSize: 13 }}>正在探测本地工具链...</div>;
  }

  const overrides = draftOverrides ?? state.toolOverrides;
  const probeByTool: Readonly<Record<ExternalToolName, ToolProbeStatus | undefined>> = {
    ffmpeg: state.toolchain?.ffmpeg,
    ffprobe: state.toolchain?.ffprobe,
    'yt-dlp': state.toolchain?.ytdlp,
    'js-runtime': state.toolchain?.jsRuntime,
  };

  async function handleSave(): Promise<void> {
    setSavedNotice(false);
    const ok = await state.saveAllSettings({ toolOverrides: overrides });
    if (ok) {
      setDraftOverrides(null);
      setSavedNotice(true);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="settings-card">
        <div className="settings-card-head">
          <div className="settings-card-title" style={{ margin: 0 }}>
            解析优先级：手动指定 &gt; userData/bin &gt; 随包内置 &gt; 系统 PATH
          </div>
          <button
            type="button"
            className="pill-btn"
            disabled={state.probing}
            onClick={() => void state.reprobeToolchain()}
          >
            <RefreshCw size={12} />
            <span>{state.probing ? '检测中...' : '重新检测'}</span>
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {TOOL_ITEMS.map(({ key, label }) => {
            const status = probeByTool[key];
            const ready = status?.ready ?? false;
            return (
              <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 12,
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{label}</span>
                  <span style={{ color: ready ? 'var(--success)' : 'var(--muted)' }}>
                    {ready
                      ? `已就绪 · ${SOURCE_LABELS[status?.source ?? 'path']}`
                      : status?.path
                        ? '已找到，版本检测失败'
                        : '未检测到'}
                  </span>
                </div>
                {status?.version && (
                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>{status.version}</div>
                )}
                <input
                  className="settings-input"
                  type="text"
                  value={overrides[key] ?? ''}
                  onChange={(e) => {
                    setDraftOverrides({ ...overrides, [key]: e.target.value });
                    setSavedNotice(false);
                  }}
                  placeholder={`可选：手动指定 ${key} 可执行文件绝对路径`}
                />
              </div>
            );
          })}
        </div>
      </div>

      {state.error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{state.error}</div>}
      {savedNotice && (
        <div style={{ color: 'var(--success)', fontSize: 12 }}>已保存路径并重新检测</div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="primary-btn"
          disabled={state.saving}
          onClick={() => void handleSave()}
        >
          {state.saving ? '保存中...' : '保存工具路径'}
        </button>
      </div>
    </div>
  );
}
