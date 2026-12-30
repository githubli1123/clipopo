import type { DesktopDocDto } from '../../../shared/ipc.js';

export function syncBadgeText(doc: Pick<DesktopDocDto, 'syncStatus' | 'baseVersion'>): string {
  switch (doc.syncStatus) {
    case 'conflict':
      return '旧版冲突副本';
    case 'pending_cloud_revoke':
      return '旧版未完成的云端移除请求';
    case 'deleted':
      return '已删除';
    case 'local':
      return '旧版本地文档';
    case 'pending_upload':
      return '旧版未上传草稿';
    case 'synced':
      return `已同步 v${doc.baseVersion}`;
  }
}
