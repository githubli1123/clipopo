import type { ExternalToolName, ToolchainSource, ToolProbeStatus } from '@clipopo/shared';
import { ArrowsClockwiseIcon } from '@phosphor-icons/react';
import { useCallback, useMemo, useState, type JSX, type RefObject } from 'react';
import type { VideoToolOverrides } from '../../../../shared/ipc.js';
import { useRegisterSettingsGuard } from '../../hooks/useRegisterSettingsGuard.js';
import type { VideoSettingsState } from '../../hooks/useVideoSettings.js';
import { Button } from '../ui/index.js';
import type { SettingsDirtyGuard } from './settings-draft.js';
import styles from './SettingsShared.module.css';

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
  readonly dirtyGuardRef?: RefObject<SettingsDirtyGuard | null>;
}): JSX.Element {
  const { state, dirtyGuardRef } = props;
  const [draftOverrides, setDraftOverrides] = useState<VideoToolOverrides | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const overrides = draftOverrides ?? state.toolOverrides;
  const resetDrafts = useCallback(() => setDraftOverrides(null), []);

  const handleSave = useCallback(async (): Promise<boolean> => {
    setSavedNotice(false);
    const ok = await state.saveAllSettings({ toolOverrides: overrides });
    if (ok) {
      setDraftOverrides(null);
      setSavedNotice(true);
    }
    return ok;
  }, [overrides, state]);

  const guard = useMemo<SettingsDirtyGuard>(
    () => ({ isDirty: () => draftOverrides !== null, save: handleSave, discard: resetDrafts }),
    [draftOverrides, handleSave, resetDrafts],
  );
  useRegisterSettingsGuard(dirtyGuardRef, state.loading ? null : guard);

  if (state.loading) return <div className={styles.loading}>正在探测本地工具链...</div>;

  const probeByTool: Readonly<Record<ExternalToolName, ToolProbeStatus | undefined>> = {
    ffmpeg: state.toolchain?.ffmpeg,
    ffprobe: state.toolchain?.ffprobe,
    'yt-dlp': state.toolchain?.ytdlp,
    'js-runtime': state.toolchain?.jsRuntime,
  };

  return (
    <div className={styles.stack}>
      <section className={styles.groupSection}>
        <div className={styles.actionsBetween}>
          <h3 className={styles.groupTitle}>本地依赖与路径覆盖</h3>
          <Button
            icon={ArrowsClockwiseIcon}
            busy={state.probing}
            disabled={state.probing}
            onClick={() => void state.reprobeToolchain()}
          >
            重新检测
          </Button>
        </div>

        <div className={styles.card}>
          {TOOL_ITEMS.map(({ key, label }) => {
            const status = probeByTool[key];
            const ready = status?.ready ?? false;
            return (
              <div key={key} className={styles.rowBlock}>
                <div className={styles.actionsBetween}>
                  <span className={styles.rowTitle}>{label}</span>
                  <span className={styles.toolStatus} data-ready={ready || undefined}>
                    {ready
                      ? `已就绪 · ${SOURCE_LABELS[status?.source ?? 'path']}`
                      : status?.path
                        ? '已找到，版本检测失败'
                        : '未检测到'}
                  </span>
                </div>
                {status?.version && <div className={styles.monoHint}>{status.version}</div>}
                <input
                  aria-label={`${label} 路径`}
                  className={styles.input}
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
        <div className={styles.mutedText}>
          解析优先级：手动指定 &gt; userData/bin &gt; 随包内置 &gt; 系统 PATH。
        </div>
      </section>

      {state.error && (
        <div className={styles.notice} data-tone="danger" role="alert">
          {state.error}
        </div>
      )}
      {savedNotice && (
        <div className={styles.notice} data-tone="success" role="status">
          已保存路径并重新检测
        </div>
      )}

      <div className={styles.actions}>
        <Button variant="primary" busy={state.saving} onClick={() => void handleSave()}>
          保存工具路径
        </Button>
      </div>
    </div>
  );
}
