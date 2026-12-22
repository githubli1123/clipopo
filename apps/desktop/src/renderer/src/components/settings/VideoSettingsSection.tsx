import {
  DEFAULT_VIDEO_SAFETY_VALVES,
  type VideoPreset,
  type VideoQualityCap,
} from '@clipopo/shared';
import { useState, type JSX } from 'react';
import type { VideoSettingsState } from '../../hooks/useVideoSettings.js';

interface PresetCardMeta {
  readonly id: VideoPreset;
  readonly title: string;
  readonly badge: string;
  readonly desc: string;
}

const PRESET_CARDS: readonly PresetCardMeta[] = [
  {
    id: 'lightweight',
    title: '轻量速存',
    badge: '默认',
    desc: '秒存正文、封面、元数据与现成字幕，几乎不占本地空间。',
  },
  {
    id: 'notes_only',
    title: '笔记提取',
    badge: '省空间',
    desc: '拉流提取字幕/转写并抽取关键帧，完成后自动清理临时原片。',
  },
  {
    id: 'full_archive',
    title: '完整归档',
    badge: '防失效',
    desc: '原片完整存入本地 CAS 并提取笔记与关键帧（>25MB 仅留本地）。',
  },
];

export function VideoSettingsSection(props: { readonly state: VideoSettingsState }): JSX.Element {
  const { state } = props;
  const [draftPreset, setDraftPreset] = useState<VideoPreset | null>(null);
  const [draftQuality, setDraftQuality] = useState<VideoQualityCap | null>(null);
  const [draftMaxMb, setDraftMaxMb] = useState<string | null>(null);
  const [draftMaxMin, setDraftMaxMin] = useState<string | null>(null);
  const [draftMultiThreshold, setDraftMultiThreshold] = useState<string | null>(null);
  const [draftProxy, setDraftProxy] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);

  if (state.loading) {
    return <div style={{ color: 'var(--muted)', fontSize: 13 }}>正在加载视频设置...</div>;
  }

  const base = state.settings ?? {
    preset: 'lightweight' as const,
    noteStyle: 'concise' as const,
    safetyValves: { ...DEFAULT_VIDEO_SAFETY_VALVES },
  };
  const preset = draftPreset ?? base.preset;
  const qualityCap = draftQuality ?? base.safetyValves.qualityCap;
  const maxMb =
    draftMaxMb ?? String(Math.round(base.safetyValves.maxAutoArchiveBytes / 1024 / 1024));
  const maxMin =
    draftMaxMin ?? String(Math.round(base.safetyValves.maxAutoArchiveDurationSec / 60));
  const multiThreshold =
    draftMultiThreshold ?? String(base.safetyValves.multiVideoAutoArchiveThreshold);
  const proxyUrl = draftProxy ?? state.proxyUrl;

  const markDirty = (): void => setSavedNotice(false);

  async function handleSave(): Promise<void> {
    const parsedMb = Math.max(10, Number.parseInt(maxMb, 10) || 500);
    const parsedMin = Math.max(1, Number.parseInt(maxMin, 10) || 30);
    const parsedMulti = Math.max(1, Number.parseInt(multiThreshold, 10) || 3);

    const ok = await state.saveAllSettings({
      settings: {
        ...base,
        preset,
        safetyValves: {
          ...base.safetyValves,
          qualityCap,
          maxAutoArchiveBytes: parsedMb * 1024 * 1024,
          maxAutoArchiveDurationSec: parsedMin * 60,
          multiVideoAutoArchiveThreshold: parsedMulti,
        },
      },
      proxyUrl,
    });
    if (ok) {
      setDraftPreset(null);
      setDraftQuality(null);
      setDraftMaxMb(null);
      setDraftMaxMin(null);
      setDraftMultiThreshold(null);
      setDraftProxy(null);
      setSavedNotice(true);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="settings-card">
        <div className="settings-card-title">默认采集预设</div>
        <div className="settings-preset-grid">
          {PRESET_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              className={`settings-preset-card ${preset === card.id ? 'active' : ''}`}
              onClick={() => {
                setDraftPreset(card.id);
                markDirty();
              }}
            >
              <div
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
              >
                <span style={{ fontWeight: 600, fontSize: 13 }}>{card.title}</span>
                <span className="profile-badge">{card.badge}</span>
              </div>
              <span
                style={{ color: 'var(--muted)', fontSize: 12, lineHeight: 1.45, textAlign: 'left' }}
              >
                {card.desc}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="settings-card">
        <div className="settings-card-title">防爆安全阀</div>
        <div className="settings-field-grid">
          <label className="settings-field">
            <span>画质上限（优先 H.264）</span>
            <select
              className="settings-input"
              value={qualityCap}
              onChange={(e) => {
                setDraftQuality(e.target.value as VideoQualityCap);
                markDirty();
              }}
            >
              <option value="720p">720p（省空间）</option>
              <option value="1080p">1080p（推荐）</option>
              <option value="best">原画（不限分辨率）</option>
            </select>
          </label>
          <label className="settings-field">
            <span>单视频体积确认阈值（MB）</span>
            <input
              className="settings-input"
              type="number"
              min={10}
              value={maxMb}
              onChange={(e) => {
                setDraftMaxMb(e.target.value);
                markDirty();
              }}
            />
          </label>
          <label className="settings-field">
            <span>单视频时长确认阈值（分钟）</span>
            <input
              className="settings-input"
              type="number"
              min={1}
              value={maxMin}
              onChange={(e) => {
                setDraftMaxMin(e.target.value);
                markDirty();
              }}
            />
          </label>
          <label className="settings-field">
            <span>多视频页面保护阈值（个）</span>
            <input
              className="settings-input"
              type="number"
              min={1}
              value={multiThreshold}
              onChange={(e) => {
                setDraftMultiThreshold(e.target.value);
                markDirty();
              }}
            />
          </label>
        </div>
      </div>

      <div className="settings-card">
        <div className="settings-card-title">网络代理（透传给 yt-dlp）</div>
        <input
          className="settings-input"
          type="text"
          value={proxyUrl}
          onChange={(e) => {
            setDraftProxy(e.target.value);
            markDirty();
          }}
          placeholder="例如：http://127.0.0.1:7890（留空则直连/使用系统默认）"
        />
      </div>

      <div className="settings-card">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div>
            <div className="settings-card-title" style={{ marginBottom: 4 }}>
              本地字幕缓存
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              {state.transcriptCacheStats
                ? `已缓存 ${String(state.transcriptCacheStats.count)} 条字幕，约 ${(state.transcriptCacheStats.totalBytes / 1024).toFixed(1)} KB（重总结可直接复用以省转写费用）`
                : '用于避免重复调用语音转写接口'}
            </div>
          </div>
          <button
            type="button"
            className="pill-btn"
            disabled={!state.transcriptCacheStats || state.transcriptCacheStats.count === 0}
            onClick={() => {
              void state.clearTranscriptCache().then((removed) => {
                if (removed !== null) {
                  setCacheNotice(`已清空 ${String(removed)} 条本地字幕缓存`);
                }
              });
            }}
          >
            清空字幕缓存
          </button>
        </div>
        {cacheNotice && (
          <div style={{ color: 'var(--success)', fontSize: 12, marginTop: 8 }}>{cacheNotice}</div>
        )}
      </div>

      {state.error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{state.error}</div>}
      {savedNotice && (
        <div style={{ color: 'var(--success)', fontSize: 12 }}>已保存视频与代理设置</div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="primary-btn"
          disabled={state.saving}
          onClick={() => void handleSave()}
        >
          {state.saving ? '保存中...' : '保存视频设置'}
        </button>
      </div>
    </div>
  );
}
