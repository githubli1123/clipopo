import type { DesktopDocDto } from '../../../shared/ipc.js';
export function syncBadgeText(doc: Pick<DesktopDocDto, 'syncStatus' | 'baseVersion'>): {
  readonly label: string;
  readonly color: string;
} {
  if (doc.syncStatus === 'conflict') {
    return { label: '冲突副本', color: 'var(--danger)' };
  }
  if (doc.syncStatus === 'pending_cloud_revoke')
    return { label: '待移除云端副本', color: 'var(--warning)' };
  if (doc.syncStatus === 'deleted') return { label: '已删除', color: 'var(--warning)' };
  if (doc.syncStatus === 'local') {
    return { label: '仅本地', color: 'var(--warning)' };
  }
  if (doc.syncStatus === 'pending_upload') {
    return { label: '待同步', color: 'var(--accent)' };
  }
  return { label: `已同步 v${doc.baseVersion}`, color: 'var(--success)' };
}
