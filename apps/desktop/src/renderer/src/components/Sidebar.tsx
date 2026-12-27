import {
  Cloud,
  FolderSync,
  Layers,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  Settings,
  UserCheck,
} from 'lucide-react';
import type { JSX } from 'react';
import type {
  ClipTaskDto,
  DesktopAuthState,
  DesktopDocSummaryDto,
  DesktopSettingsDto,
  SyncStatusDto,
  VideoJobDto,
} from '../../../shared/ipc.js';
import { syncBadgeText } from './sync-status.js';
import type { DocFilterKind } from '../hooks/useClipopoApp.js';
import { domainLabelFromUrl } from '../utils/markdown.js';
import type { SettingsSectionId } from './settings/SettingsPage.js';
import { SidebarVideoJobs } from './SidebarVideoJobs.js';

interface SidebarProps {
  readonly docs: readonly DesktopDocSummaryDto[];
  readonly clipTasks: readonly ClipTaskDto[];
  readonly videoJobs: readonly VideoJobDto[];
  readonly activeDocId: string | null;
  readonly activeTaskId: string | null;
  readonly activeVideoJobId: string | null;
  readonly filterKind: DocFilterKind;
  readonly searchQuery: string;
  readonly authState: DesktopAuthState | null;
  readonly syncStatus: SyncStatusDto | null;
  readonly settings: DesktopSettingsDto | null;
  readonly syncing: boolean;
  readonly onCollapse: () => void;
  readonly onSelectDoc: (id: string) => void;
  readonly onSelectTask: (taskId: string) => void;
  readonly onSelectVideoJob: (jobId: string) => void;
  readonly onCancelVideoJob: (jobId: string) => void;
  readonly onRetryVideoJob: (jobId: string) => void;
  readonly onDismissVideoJob: (jobId: string) => void;
  readonly onFilterChange: (kind: DocFilterKind) => void;
  readonly onSearchChange: (q: string) => void;
  readonly onOpenCapture: () => void;
  readonly onOpenSettings: (section: SettingsSectionId) => void;
  readonly onSyncNow: () => void;
}

function taskStatusMeta(task: ClipTaskDto): {
  readonly dotColor: string;
  readonly pulsing: boolean;
  readonly label: string;
} {
  if (task.status === 'failed') {
    return { dotColor: 'var(--danger)', pulsing: false, label: '失败' };
  }
  if (task.status === 'queued') {
    return {
      dotColor: 'var(--muted)',
      pulsing: false,
      label: task.queuePosition > 0 ? `排队 #${String(task.queuePosition)}` : '排队',
    };
  }
  if (task.stage === 'waiting_user') {
    return { dotColor: 'var(--warning)', pulsing: true, label: '需验证' };
  }
  return { dotColor: 'var(--accent)', pulsing: true, label: '采集中' };
}

function statusColor(doc: DesktopDocSummaryDto): string {
  switch (doc.syncStatus) {
    case 'synced':
      return 'var(--success)';
    case 'pending_upload':
    case 'pending_cloud_revoke':
      return 'var(--accent)';
    case 'conflict':
      return 'var(--danger)';
    case 'local':
    case 'deleted':
      return 'var(--warning)';
  }
}

export function Sidebar(props: SidebarProps): JSX.Element {
  const {
    docs,
    clipTasks,
    videoJobs,
    activeDocId,
    activeTaskId,
    activeVideoJobId,
    filterKind,
    searchQuery,
    authState,
    syncStatus,
    settings,
    syncing,
    onCollapse,
    onSelectDoc,
    onSelectTask,
    onSelectVideoJob,
    onCancelVideoJob,
    onRetryVideoJob,
    onDismissVideoJob,
    onFilterChange,
    onSearchChange,
    onOpenCapture,
    onOpenSettings,
    onSyncNow,
  } = props;

  const filtered = docs.filter((doc) => filterKind === 'all' || doc.kind === filterKind);
  const visibleTasks = filterKind === 'note' ? [] : clipTasks;
  const visibleVideoJobs = filterKind === 'note' ? [] : videoJobs;
  const activeQueueCount =
    clipTasks.filter((t) => t.status === 'running' || t.status === 'queued').length +
    videoJobs.filter((j) => j.status === 'running' || j.status === 'queued').length;

  const clipCount = docs.filter((d) => d.kind === 'article_clip').length;
  const noteCount = docs.filter((d) => d.kind === 'note').length;

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span className="brand-mark">
            <Layers size={14} />
          </span>
          <span style={{ fontSize: 13, fontWeight: 700 }}>clipopo</span>
          {settings?.instanceName && (
            <span className="instance-badge">{settings.instanceName}</span>
          )}
        </div>
        <button type="button" className="icon-btn" onClick={onCollapse} title="收起侧边栏">
          <PanelLeftClose size={16} />
        </button>
      </div>

      <div className="sidebar-controls">
        <button type="button" className="primary-btn" onClick={onOpenCapture}>
          <Plus size={14} />
          <span>{activeQueueCount > 0 ? `采集 / 新建 · ${activeQueueCount}` : '采集 / 新建'}</span>
        </button>

        <div className="search-box">
          <Search size={13} />
          <input
            type="text"
            className="search-input"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="全文搜索标题、正文、标签..."
          />
        </div>

        <div className="segmented-tabs">
          <button
            type="button"
            className={`segmented-tab ${filterKind === 'all' ? 'active' : ''}`}
            onClick={() => onFilterChange('all')}
          >
            全部 {docs.length}
          </button>
          <button
            type="button"
            className={`segmented-tab ${filterKind === 'article_clip' ? 'active' : ''}`}
            onClick={() => onFilterChange('article_clip')}
          >
            剪藏 {clipCount}
          </button>
          <button
            type="button"
            className={`segmented-tab ${filterKind === 'note' ? 'active' : ''}`}
            onClick={() => onFilterChange('note')}
          >
            笔记 {noteCount}
          </button>
        </div>
      </div>

      <div className="doc-list">
        {visibleTasks.map((task) => {
          const domain = domainLabelFromUrl(task.url, 'article_clip');
          const status = taskStatusMeta(task);
          return (
            <button
              key={`task-${task.id}`}
              type="button"
              className={`doc-item ${task.id === activeTaskId ? 'active' : ''}`}
              onClick={() => onSelectTask(task.id)}
              title={task.message}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span className="domain-badge">{domain.badge}</span>
                <span
                  style={{
                    fontSize: 12,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {task.displayTitle}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                <span className="task-item-tag">{status.label}</span>
                <span
                  className={`status-dot ${status.pulsing ? 'pulsing' : ''}`}
                  style={{ background: status.dotColor }}
                />
              </div>
            </button>
          );
        })}

        <SidebarVideoJobs
          jobs={visibleVideoJobs}
          activeJobId={activeVideoJobId}
          onSelectJob={onSelectVideoJob}
          onCancelJob={onCancelVideoJob}
          onRetryJob={onRetryVideoJob}
          onDismissJob={onDismissVideoJob}
        />

        {filtered.length === 0 && visibleTasks.length === 0 && visibleVideoJobs.length === 0 ? (
          <div
            style={{
              padding: '28px 10px',
              textAlign: 'center',
              fontSize: 12,
              color: 'var(--muted)',
            }}
          >
            暂无匹配条目
          </div>
        ) : (
          filtered.map((doc) => {
            const domain = domainLabelFromUrl(doc.sourceUrl, doc.kind);
            return (
              <button
                key={doc.id}
                type="button"
                className={`doc-item ${!activeTaskId && !activeVideoJobId && doc.id === activeDocId ? 'active' : ''}`}
                onClick={() => onSelectDoc(doc.id)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span className="domain-badge">{domain.badge}</span>
                  <span
                    style={{
                      fontSize: 12,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {doc.syncStatus === 'conflict' && (
                      <span style={{ color: 'var(--danger)', marginRight: 4 }}>[冲突副本]</span>
                    )}
                    {doc.title}
                  </span>
                </div>
                <span
                  className="status-dot"
                  style={{ background: statusColor(doc) }}
                  title={syncBadgeText(doc).label}
                />
              </button>
            );
          })
        )}
      </div>

      <div className="sidebar-dock">
        <button type="button" className="dock-row" onClick={() => onOpenSettings('account')}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            {authState?.authenticated ? <UserCheck size={14} /> : <Cloud size={14} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {authState?.authenticated ? authState.user?.email : '登录云同步'}
            </span>
          </span>
          <span style={{ color: 'var(--accent)' }}>
            {authState?.authenticated ? authState.device?.name : '未登录'}
          </span>
        </button>

        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="dock-row"
            style={{ flex: 1 }}
            onClick={onSyncNow}
            disabled={syncing}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <RefreshCw size={13} />
              <span>{syncing ? '同步中...' : '同步'}</span>
            </span>
            <span style={{ color: 'var(--muted)' }}>
              {syncStatus ? `待传 ${syncStatus.pendingCount}` : ''}
            </span>
          </button>

          <button
            type="button"
            className="dock-row"
            style={{ width: 'auto' }}
            onClick={() => onOpenSettings('sync')}
            title="Obsidian 单向 MD 镜像设置"
          >
            <FolderSync size={13} />
            <span style={{ color: settings?.mirrorEnabled ? 'var(--success)' : 'var(--muted)' }}>
              {settings?.mirrorEnabled ? 'MD开' : 'MD关'}
            </span>
          </button>

          <button
            type="button"
            className="dock-row"
            style={{ width: 'auto', padding: '0 8px' }}
            onClick={() => onOpenSettings('video')}
            title="打开设置"
          >
            <Settings size={13} />
          </button>
        </div>
      </div>
    </aside>
  );
}
