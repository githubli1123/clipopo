import { ArrowsClockwiseIcon, CloudIcon, GearIcon, WarningCircleIcon } from '@phosphor-icons/react';
import type { SyncStatusDto } from '../../../shared/ipc.js';
import type { SettingsSectionId } from './settings/SettingsPage.js';
import styles from './Sidebar.module.css';

export function SidebarFooter({
  syncStatus,
  instanceName,
  syncing,
  onOpenSettings,
  onSyncNow,
  conflicts,
}: {
  syncStatus: SyncStatusDto | null;
  instanceName?: string | null;
  syncing: boolean;
  onOpenSettings: (id: SettingsSectionId) => void;
  onSyncNow: () => void;
  conflicts: number;
}) {
  const busySync = syncing || syncStatus?.state === 'syncing';
  const hasSyncError = !busySync && syncStatus?.state === 'error';

  const syncLabel = busySync ? '同步中' : syncStatus?.lastSyncedAt ? '已同步' : '立即同步';

  return (
    <div className={styles.footerWrap}>
      {(hasSyncError || conflicts > 0) && (
        <button
          type="button"
          className={styles.syncAlert}
          onClick={() => (hasSyncError ? onSyncNow() : onOpenSettings('sync'))}
          title={
            hasSyncError
              ? (syncStatus?.lastError ?? '同步失败，点击重试')
              : `存在 ${conflicts} 个冲突副本`
          }
        >
          <WarningCircleIcon size={14} aria-hidden="true" />
          <span className={styles.syncAlertText}>
            {hasSyncError
              ? `同步失败，点击重试${syncStatus?.lastError ? ` · ${syncStatus.lastError}` : ''}`
              : `存在 ${conflicts} 个冲突副本 · 查看详情`}
          </span>
        </button>
      )}

      <div className={styles.footer}>
        <button
          type="button"
          data-settings-trigger
          className={styles.footerBtn}
          onClick={() => onOpenSettings('appearance')}
        >
          <GearIcon size={14} aria-hidden="true" />
          <span>设置</span>
          {instanceName && <span className={styles.instanceBadge}>{instanceName}</span>}
        </button>

        {!hasSyncError && (
          <button
            type="button"
            className={styles.footerBtn}
            data-tone={busySync ? 'accent' : 'muted'}
            disabled={busySync}
            onClick={onSyncNow}
            title="点击立即同步"
          >
            {busySync ? (
              <ArrowsClockwiseIcon size={14} className={styles.spin} aria-hidden="true" />
            ) : (
              <CloudIcon size={14} aria-hidden="true" />
            )}
            <span>{syncLabel}</span>
          </button>
        )}
      </div>
    </div>
  );
}
