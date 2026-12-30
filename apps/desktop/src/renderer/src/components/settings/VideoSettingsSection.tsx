import {
  DEFAULT_VIDEO_SAFETY_VALVES,
  type VideoPreset,
  type VideoQualityCap,
} from '@clipopo/shared';
import { CheckCircleIcon } from '@phosphor-icons/react';
import { useCallback, useMemo, useState, type JSX, type RefObject } from 'react';
import { useRegisterSettingsGuard } from '../../hooks/useRegisterSettingsGuard.js';
import type { VideoSettingsState } from '../../hooks/useVideoSettings.js';
import { Button } from '../ui/index.js';
import type { SettingsDirtyGuard } from './settings-draft.js';
import styles from './SettingsShared.module.css';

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
    badge: '极速',
    desc: '秒存正文、封面、元数据与现成字幕，几乎不占本地空间。',
  },
  {
    id: 'notes_only',
    title: '笔记提取',
    badge: '省空间',
    desc: '提取可用字幕和关键帧，完成后自动清理临时原片。',
  },
  {
    id: 'full_archive',
    title: '完整归档',
    badge: '默认',
    desc: '原片完整存入本地并提取笔记与关键帧（超过 25MB 仅留本地）。',
  },
];

export function VideoSettingsSection(props: {
  readonly state: VideoSettingsState;
  readonly dirtyGuardRef?: RefObject<SettingsDirtyGuard | null>;
}): JSX.Element {
  const { state, dirtyGuardRef } = props;
  const [draftPreset, setDraftPreset] = useState<VideoPreset | null>(null);
  const [draftQuality, setDraftQuality] = useState<VideoQualityCap | null>(null);
  const [draftMaxMb, setDraftMaxMb] = useState<string | null>(null);
  const [draftMaxMin, setDraftMaxMin] = useState<string | null>(null);
  const [draftMultiThreshold, setDraftMultiThreshold] = useState<string | null>(null);
  const [draftProxy, setDraftProxy] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);

  const base = useMemo(
    () =>
      state.settings ?? {
        preset: 'full_archive' as const,
        noteStyle: 'concise' as const,
        safetyValves: { ...DEFAULT_VIDEO_SAFETY_VALVES },
      },
    [state.settings],
  );
  const preset = draftPreset ?? base.preset;
  const qualityCap = draftQuality ?? base.safetyValves.qualityCap;
  const maxMb =
    draftMaxMb ?? String(Math.round(base.safetyValves.maxAutoArchiveBytes / 1024 / 1024));
  const maxMin =
    draftMaxMin ?? String(Math.round(base.safetyValves.maxAutoArchiveDurationSec / 60));
  const multiThreshold =
    draftMultiThreshold ?? String(base.safetyValves.multiVideoAutoArchiveThreshold);
  const proxyUrl = draftProxy ?? state.proxyUrl;

  const isDirty =
    draftPreset !== null ||
    draftQuality !== null ||
    draftMaxMb !== null ||
    draftMaxMin !== null ||
    draftMultiThreshold !== null ||
    draftProxy !== null;

  const resetDrafts = useCallback(() => {
    setDraftPreset(null);
    setDraftQuality(null);
    setDraftMaxMb(null);
    setDraftMaxMin(null);
    setDraftMultiThreshold(null);
    setDraftProxy(null);
  }, []);

  const handleSave = useCallback(async (): Promise<boolean> => {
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
      resetDrafts();
      setSavedNotice(true);
    }
    return ok;
  }, [base, maxMb, maxMin, multiThreshold, preset, proxyUrl, qualityCap, resetDrafts, state]);

  const guard = useMemo<SettingsDirtyGuard>(
    () => ({ isDirty: () => isDirty, save: handleSave, discard: resetDrafts }),
    [handleSave, isDirty, resetDrafts],
  );
  useRegisterSettingsGuard(dirtyGuardRef, state.loading ? null : guard);

  if (state.loading) {
    return <div className={styles.loading}>正在加载视频设置...</div>;
  }

  const markDirty = (): void => setSavedNotice(false);

  return (
    <div className={styles.stack}>
      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>默认采集预设</h3>
        <div className={styles.presetGrid}>
          {PRESET_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              className={styles.presetCard}
              data-active={preset === card.id || undefined}
              aria-pressed={preset === card.id}
              onClick={() => {
                setDraftPreset(card.id);
                markDirty();
              }}
            >
              <div className={styles.presetHead}>
                <span className={styles.presetTitle}>
                  {card.title}
                  {preset === card.id && <CheckCircleIcon size={14} aria-hidden="true" />}
                </span>
                <span className={styles.badge}>{card.badge}</span>
              </div>
              <span className={styles.presetDesc}>{card.desc}</span>
            </button>
          ))}
        </div>
      </section>

      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>采集限制</h3>
        <div className={styles.cardPadded}>
          <div className={styles.fieldGrid}>
            <label className={styles.field}>
              <span>画质上限（优先 H.264）</span>
              <select
                className={styles.select}
                value={qualityCap}
                onChange={(e) => {
                  setDraftQuality(e.target.value as VideoQualityCap);
                  markDirty();
                }}
              >
                <option value="720p">720p（推荐 · 省空间）</option>
                <option value="1080p">1080p（高清）</option>
                <option value="best">原画（不限分辨率）</option>
              </select>
            </label>
            <label className={styles.field}>
              <span>单视频体积确认阈值（MB）</span>
              <input
                className={styles.input}
                type="number"
                min={10}
                value={maxMb}
                onChange={(e) => {
                  setDraftMaxMb(e.target.value);
                  markDirty();
                }}
              />
            </label>
            <label className={styles.field}>
              <span>单视频时长确认阈值（分钟）</span>
              <input
                className={styles.input}
                type="number"
                min={1}
                value={maxMin}
                onChange={(e) => {
                  setDraftMaxMin(e.target.value);
                  markDirty();
                }}
              />
            </label>
            <label className={styles.field}>
              <span>多视频页面保护阈值（个）</span>
              <input
                className={styles.input}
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
      </section>

      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>网络代理</h3>
        <div className={styles.cardPadded}>
          <label className={styles.field}>
            <span>代理地址（留空则直连或使用系统默认）</span>
            <input
              className={styles.input}
              type="text"
              value={proxyUrl}
              onChange={(e) => {
                setDraftProxy(e.target.value);
                markDirty();
              }}
              placeholder="例如：http://127.0.0.1:8080"
            />
          </label>
        </div>
      </section>

      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>本地字幕缓存</h3>
        <div className={styles.card}>
          <div className={styles.row}>
            <div className={styles.rowText}>
              <div className={styles.rowTitle}>复用已提取字幕</div>
              <div className={styles.rowHint}>
                {state.transcriptCacheStats
                  ? `已缓存 ${String(state.transcriptCacheStats.count)} 条字幕，约 ${(state.transcriptCacheStats.totalBytes / 1024).toFixed(1)} KB。`
                  : '重新整理视频笔记时可复用本机已提取的字幕。'}
              </div>
            </div>
            <Button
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
            </Button>
          </div>
        </div>
        {cacheNotice && (
          <div className={styles.notice} data-tone="success" role="status">
            {cacheNotice}
          </div>
        )}
      </section>

      {state.error && (
        <div className={styles.notice} data-tone="danger" role="alert">
          {state.error}
        </div>
      )}
      {savedNotice && (
        <div className={styles.notice} data-tone="success" role="status">
          已保存视频与代理设置
        </div>
      )}

      <div className={styles.actions}>
        <Button variant="primary" busy={state.saving} onClick={() => void handleSave()}>
          保存视频设置
        </Button>
      </div>
    </div>
  );
}
