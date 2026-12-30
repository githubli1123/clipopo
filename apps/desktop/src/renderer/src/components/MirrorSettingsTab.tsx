import { FolderOpenIcon, TrashIcon } from '@phosphor-icons/react';
import { useCallback, useMemo, useState, type JSX, type RefObject } from 'react';
import type { DesktopSettingsDto, SettingsSetMirrorConfigInput } from '../../../shared/ipc.js';
import { useDiagnosticsSettings } from '../hooks/useDiagnostics.js';
import { useRegisterSettingsGuard } from '../hooks/useRegisterSettingsGuard.js';
import { MarkdownTransferSection } from './MarkdownTransferSection.js';
import type { SettingsDirtyGuard } from './settings/settings-draft.js';
import styles from './settings/SettingsShared.module.css';
import { Button, Switch } from './ui/index.js';

interface MirrorSettingsTabProps {
  readonly settings: DesktopSettingsDto | null;
  readonly dirtyGuardRef?: RefObject<SettingsDirtyGuard | null>;
  readonly onSetMirrorConfig: (input: SettingsSetMirrorConfigInput) => Promise<boolean>;
  readonly onPickMirrorDir: () => Promise<string | null>;
  readonly onMirrorAll: () => Promise<void>;
  readonly onCleanupOrphanBlobs: () => Promise<void>;
  readonly onDocumentsChanged?: () => void;
}

export function MirrorSettingsTab(props: MirrorSettingsTabProps): JSX.Element {
  const {
    settings,
    dirtyGuardRef,
    onSetMirrorConfig,
    onPickMirrorDir,
    onMirrorAll,
    onCleanupOrphanBlobs,
    onDocumentsChanged,
  } = props;

  const baseEnabled = settings?.mirrorEnabled ?? false;
  const baseDir = settings?.mirrorTargetDir ?? '';
  const [mirrorEnabled, setMirrorEnabled] = useState(baseEnabled);
  const [mirrorTargetDir, setMirrorTargetDir] = useState(baseDir);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const diagnostics = useDiagnosticsSettings();
  const usedMb = ((diagnostics.status?.totalBytes ?? 0) / (1024 * 1024)).toFixed(2);
  const maxMb = ((diagnostics.status?.maxBytes ?? 25 * 1024 * 1024) / (1024 * 1024)).toFixed(0);
  const isDirty = mirrorEnabled !== baseEnabled || mirrorTargetDir !== baseDir;

  const saveMirror = useCallback(async (): Promise<boolean> => {
    setSaving(true);
    setSaveFailed(false);
    try {
      const ok = await onSetMirrorConfig({ enabled: mirrorEnabled, targetDir: mirrorTargetDir });
      setSaveFailed(!ok);
      return ok;
    } catch {
      setSaveFailed(true);
      return false;
    } finally {
      setSaving(false);
    }
  }, [mirrorEnabled, mirrorTargetDir, onSetMirrorConfig]);

  const guard = useMemo<SettingsDirtyGuard>(
    () => ({
      isDirty: () => isDirty,
      save: saveMirror,
      discard: () => {
        setMirrorEnabled(baseEnabled);
        setMirrorTargetDir(baseDir);
      },
    }),
    [baseDir, baseEnabled, isDirty, saveMirror],
  );
  useRegisterSettingsGuard(dirtyGuardRef, guard);

  return (
    <div className={styles.stack}>
      {settings?.defaultSyncPolicy === 'local_only' && (
        <div className={styles.notice}>此设备沿用旧设置，新内容仅保存在本机。</div>
      )}

      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>Markdown 单向镜像</h3>
        <div className={styles.card}>
          <div className={styles.row}>
            <div className={styles.rowText}>
              <div className={styles.rowTitle}>在本地文件夹保留 Markdown 副本</div>
              <div className={styles.rowHint}>
                单机本地配置，不会跨设备同步目录路径，请勿将多台电脑指向同一第三方网盘同步目录。副本按文档目录结构跟随应用内更新与删除。
              </div>
            </div>
            <Switch
              label="启用本地 Markdown 镜像"
              disabled={saving}
              checked={mirrorEnabled}
              onChange={setMirrorEnabled}
            />
          </div>
          <div className={styles.rowBlock}>
            <div className={styles.inlineRow}>
              <input
                type="text"
                aria-label="镜像目标目录"
                disabled={saving}
                className={`${styles.input} ${styles.inputGrow}`}
                value={mirrorTargetDir}
                onChange={(e) => setMirrorTargetDir(e.target.value)}
                placeholder="选择保存 Markdown 和附件的文件夹"
              />
              <Button
                icon={FolderOpenIcon}
                disabled={saving}
                onClick={() => {
                  void onPickMirrorDir().then((picked) => {
                    if (picked) setMirrorTargetDir(picked);
                  });
                }}
              >
                选择
              </Button>
            </div>
            {saveFailed && isDirty && (
              <div className={styles.notice} data-tone="danger" role="alert">
                镜像配置未保存。请检查目录后重试。
              </div>
            )}
            <div className={styles.actions}>
              <Button onClick={() => void onMirrorAll()}>立即全量镜像</Button>
              <Button
                variant="primary"
                busy={saving}
                disabled={!isDirty && !saving}
                onClick={() => void saveMirror()}
              >
                保存镜像配置
              </Button>
            </div>
          </div>
        </div>
      </section>

      <MarkdownTransferSection onDocumentsChanged={onDocumentsChanged} />

      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>存储与缓存</h3>
        <div className={styles.card}>
          <div className={styles.row}>
            <div className={styles.rowText}>
              <div className={styles.rowTitle}>本地媒体缓存清理</div>
              <div className={styles.rowHint}>
                安全清理所有账号已删除或不再被引用的本地视频/图片缓存。
              </div>
            </div>
            <Button onClick={() => void onCleanupOrphanBlobs()}>立即清理</Button>
          </div>
        </div>
      </section>

      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>剪藏诊断与失败案例上报</h3>
        <div className={styles.card}>
          <div className={styles.row}>
            <div className={styles.rowText}>
              <div className={styles.rowTitle}>自动上报剪藏失败与降级案例</div>
              <div className={styles.rowHint}>
                仅已登录且云同步任务生效，自动脱敏 Token /
                Cookie，绝不上报仅本地内容、个人笔记与本地视频。
              </div>
            </div>
            <Switch
              label="自动上报剪藏失败与降级案例"
              checked={diagnostics.status?.uploadEnabled ?? true}
              disabled={diagnostics.busy || diagnostics.loading}
              onChange={(checked) => void diagnostics.setUploadEnabled(checked)}
            />
          </div>
          <div className={styles.rowBlock}>
            <div className={styles.actionsBetween}>
              <span className={styles.mutedText}>
                本地记录占用：{usedMb} MB / {maxMb} MB（共 {diagnostics.status?.traceCount ?? 0} 条
                {diagnostics.status && diagnostics.status.pendingUploads > 0
                  ? `，待上报 ${String(diagnostics.status.pendingUploads)} 条`
                  : ''}
                ）
              </span>
              <div className={styles.inlineRow}>
                <Button
                  icon={FolderOpenIcon}
                  disabled={diagnostics.busy}
                  onClick={() => void diagnostics.openRootDir()}
                >
                  打开诊断文件夹
                </Button>
                <Button
                  icon={TrashIcon}
                  disabled={diagnostics.busy}
                  onClick={() => void diagnostics.clearAll()}
                >
                  清空记录
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
