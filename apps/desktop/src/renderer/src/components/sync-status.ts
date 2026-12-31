import type { DesktopDocDto } from '../../../shared/ipc.js';

export function syncBadgeText(doc: Pick<DesktopDocDto, 'syncStatus' | 'baseVersion'>): string {
  switch (doc.syncStatus) {
    case 'deleted':
      return '已删除';
    case 'synced':
      return `已同步 v${doc.baseVersion}`;
  }
}
