import { ArrowsClockwiseIcon, CloudIcon, GearIcon, WarningCircleIcon } from '@phosphor-icons/react';
import type { SyncStatusDto } from '../../../shared/ipc.js';
import type { SettingsSectionId } from './settings/SettingsPage.js';
import styles from './Sidebar.module.css';

export function SidebarFooter({
  signedOut,
  syncStatus,
  instanceName,
  syncing,
  onOpenSettings,
  onSyncNow,
  conflicts,
}: {
  signedOut: boolean;
  syncStatus: SyncStatusDto | null;
  instanceName?: string | null;
  syncing: boolean;
  onOpenSettings: (id: SettingsSectionId) => void;
  onSyncNow: () => void;
  conflicts: number;
}) {
  const busySync = syncing || syncStatus?.state === 'syncing';
  const hasSyncError = !signedOut && !busySync && syncStatus?.state === 'error';

  let syncLabel = '登录账号';
  let syncTone: 'muted' | 'accent' = 'muted';
  let syncAction: () => void = () => onOpenSettings('account');

  if (busySync) {
    syncLabel = '同步中';
    syncTone = 'accent';
    syncAction = onSyncNow;
  } else if (!signedOut) {
    syncAction = onSyncNow;
    syncLabel = syncStatus?.lastSyncedAt ? '已同步' : '立即同步';
  }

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
            data-tone={syncTone}
            disabled={busySync}
            onClick={syncAction}
            title={signedOut ? '登录账号' : '点击立即同步'}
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
