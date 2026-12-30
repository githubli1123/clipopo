import { PlusIcon, TrayIcon, TrashIcon } from '@phosphor-icons/react';
import { useMemo, useState, type JSX } from 'react';
import type {
  ClipTaskDto,
  DesktopAuthState,
  DesktopDocSummaryDto,
  DesktopSettingsDto,
  SyncStatusDto,
  VideoJobDto,
} from '../../../shared/ipc.js';
import type { DocFilterKind } from '../hooks/useClipopoApp.js';
import { useEscapeKey } from '../hooks/useWorkspaceEffects.js';
import { groupDocsByTime } from '../utils/doc-time.js';
import { documentKinds } from './document-kind.js';
import { formatShortcut } from '../utils/platform.js';
import type { SettingsSectionId } from './settings/SettingsPage.js';
import {
  folderTree,
  FolderNavigation,
  MoveDocumentDialog,
  type MoveDoc,
} from './FolderNavigation.js';
import { RecycleBin } from './RecycleBin.js';
import { SidebarFooter } from './SidebarFooter.js';
import { SidebarDocRow } from './SidebarDocRow.js';
import { SidebarTaskRow } from './SidebarTaskRow.js';
import styles from './Sidebar.module.css';

interface SidebarProps {
  readonly docs: readonly DesktopDocSummaryDto[];
  readonly clipTasks: readonly ClipTaskDto[];
  readonly videoJobs: readonly VideoJobDto[];
  readonly activeDocId: string | null;
  readonly onCancelTask?: (id: string) => void;
  readonly onRetryTask?: (id: string) => void;
  readonly onDismissTask?: (id: string) => void;
  readonly activeTaskId: string | null;
  readonly activeVideoJobId: string | null;
  readonly filterKind: DocFilterKind;
  readonly authState: DesktopAuthState | null;
  readonly syncStatus: SyncStatusDto | null;
  readonly settings: DesktopSettingsDto | null;
  readonly syncing: boolean;
  readonly width?: number;
  readonly visible?: boolean;
  readonly overlay?: boolean;
  readonly hoverPreview?: boolean;
  readonly onCloseOverlay?: () => void;
  readonly onSelectDoc: (id: string) => void;
  readonly readOnly?: boolean;
  readonly onMoveDoc?: MoveDoc;
  readonly onRestored?: () => Promise<void>;
  readonly onDeleteDoc?: (id: string) => void;
  readonly onCopyText?: (text: string, label: string) => void;
  readonly onReparseDoc?: (id: string) => void;
  readonly onSelectTask: (taskId: string) => void;
  readonly onSelectVideoJob: (jobId: string) => void;
  readonly onCancelVideoJob: (jobId: string) => void;
  readonly onRetryVideoJob: (jobId: string) => void;
  readonly onDismissVideoJob: (jobId: string) => void;
  readonly onFilterChange: (kind: DocFilterKind) => void;
  readonly onOpenCapture: () => void;
  readonly onOpenSettings: (section: SettingsSectionId) => void;
  readonly onSyncNow: () => void;
}

const CATEGORIES: readonly {
  readonly id: DocFilterKind;
  readonly label: string;
  readonly icon: typeof TrayIcon;
}[] = [
  { id: 'all', label: '全部文档', icon: TrayIcon },
  { id: 'article_clip', ...documentKinds.article_clip },
  { id: 'note', ...documentKinds.note },
  { id: 'video_note', ...documentKinds.video_note },
];

export function Sidebar(props: SidebarProps): JSX.Element {
  const {
    docs,
    clipTasks,
    videoJobs,
    activeDocId,
    activeTaskId,
    activeVideoJobId,
    filterKind,
    authState,
    syncStatus,
    settings,
    syncing,
    width = 240,
    visible = true,
    overlay = false,
    hoverPreview = true,
    onCloseOverlay,
    onSelectDoc,
    onDeleteDoc,
    onCopyText,
    onReparseDoc,
    onSelectTask,
    onSelectVideoJob,
    onCancelVideoJob,
    onRetryVideoJob,
    onDismissVideoJob,
    onFilterChange,
    onOpenCapture,
    onOpenSettings,
    onSyncNow,
  } = props;

  const [recycleOpen, setRecycleOpen] = useState(false);
  const [moving, setMoving] = useState<DesktopDocSummaryDto | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const folders = useMemo(() => folderTree(docs), [docs]);
  const selectedFolder = folders.some((f) => f.path === folder) ? folder : null;
  const currentDoc = docs.find((doc) => doc.id === activeDocId);
  const canMove = !props.readOnly && props.onMoveDoc;
  useEscapeKey(visible && overlay && !recycleOpen && !moving, onCloseOverlay);

  const counts = useMemo(() => {
    let articleClip = 0;
    let note = 0;
    let videoNote = 0;
    let conflicts = 0;
    for (const doc of docs) {
      if (doc.kind === 'article_clip') articleClip += 1;
      else if (doc.kind === 'note') note += 1;
      else if (doc.kind === 'video_note') videoNote += 1;
      if (doc.syncStatus === 'conflict') conflicts += 1;
    }
    return {
      all: docs.length,
      article_clip: articleClip,
      note,
      video_note: videoNote,
      conflicts,
    };
  }, [docs]);

  const filtered = useMemo(
    () =>
      docs.filter((doc) =>
        selectedFolder
          ? doc.folderPath === selectedFolder || doc.folderPath?.startsWith(selectedFolder + '/')
          : filterKind === 'all' || doc.kind === filterKind,
      ),
    [docs, filterKind, selectedFolder],
  );
  const groupedDocs = useMemo(() => groupDocsByTime(filtered), [filtered]);

  const visibleTasks =
    !selectedFolder && (filterKind === 'all' || filterKind === 'article_clip') ? clipTasks : [];
  const visibleVideoJobs =
    !selectedFolder && (filterKind === 'all' || filterKind === 'video_note') ? videoJobs : [];
  const activeQueueCount =
    clipTasks.filter((t) => t.status === 'running' || t.status === 'queued').length +
    videoJobs.filter((j) => j.status === 'running' || j.status === 'queued').length;

  const signedOut = !authState?.authenticated;
  return (
    <>
      {visible && (
        <aside
          className={styles.sidebar}
          data-overlay={overlay || undefined}
          style={{ width }}
          aria-label="导航与文档列表"
        >
          <button
            type="button"
            className={styles.captureBtn}
            disabled={props.readOnly}
            onClick={onOpenCapture}
          >
            <span className={styles.captureLeft}>
              <PlusIcon size={16} aria-hidden="true" />
              <span>
                {activeQueueCount > 0 ? `采集 / 新建 · ${activeQueueCount}` : '采集 / 新建'}
              </span>
            </span>
            <span className={styles.shortcut}>{formatShortcut('⇧⌘N', 'Ctrl+Shift+N')}</span>
          </button>

          <div className={styles.list}>
            <nav className={styles.categories} aria-label="文档分类">
              {CATEGORIES.map(({ id, label, icon: Icon }) => {
                const active = !selectedFolder && filterKind === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className={styles.catRow}
                    data-active={active || undefined}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      setFolder(null);
                      onFilterChange(id);
                    }}
                  >
                    <span className={styles.catLeft}>
                      <Icon size={16} className={styles.catIcon} aria-hidden="true" />
                      <span>{label}</span>
                    </span>
                    <span className={styles.catCount}>{counts[id]}</span>
                  </button>
                );
              })}
              {props.onRestored && !signedOut && (
                <button
                  className={styles.catRow}
                  type="button"
                  onClick={() => setRecycleOpen(true)}
                >
                  <span className={styles.catLeft}>
                    <TrashIcon size={16} className={styles.catIcon} aria-hidden="true" />
                    回收站
                  </span>
                </button>
              )}
            </nav>
            <FolderNavigation
              folders={folders}
              filter={selectedFolder}
              onFilter={(path) => {
                setFolder(path);
                onFilterChange('all');
              }}
              onOrganize={
                canMove && currentDoc?.syncStatus === 'synced'
                  ? () => setMoving(currentDoc)
                  : undefined
              }
            />
            {(visibleTasks.length > 0 || visibleVideoJobs.length > 0) && (
              <div className={styles.taskList}>
                <div className={styles.groupHeader}>处理中</div>
                {visibleTasks.map((task) => (
                  <SidebarTaskRow
                    key={'clip-' + task.id}
                    task={task}
                    active={activeTaskId === task.id}
                    hoverPreview={hoverPreview}
                    onSelect={onSelectTask}
                    onCancel={props.onCancelTask}
                    onRetry={props.onRetryTask}
                    onDismiss={props.onDismissTask}
                  />
                ))}
                {visibleVideoJobs.map((job) => (
                  <SidebarTaskRow
                    key={'video-' + job.id}
                    task={job}
                    active={activeVideoJobId === job.id}
                    hoverPreview={hoverPreview}
                    onSelect={onSelectVideoJob}
                    onCancel={onCancelVideoJob}
                    onRetry={onRetryVideoJob}
                    onDismiss={onDismissVideoJob}
                  />
                ))}
              </div>
            )}

            {filtered.length === 0 ? (
              <div className={styles.empty}>
                {docs.length === 0 ? '保存网页、导入视频，或写下第一篇笔记' : '当前分类暂无文档'}
              </div>
            ) : (
              groupedDocs.map((group) => (
                <section key={group.key} aria-label={group.label}>
                  <div className={styles.groupHeader}>{group.label}</div>
                  {group.items.map((doc) => {
                    const isActive = !activeTaskId && !activeVideoJobId && doc.id === activeDocId;
                    return (
                      <SidebarDocRow
                        key={doc.id}
                        doc={doc}
                        isActive={isActive}
                        hoverPreview={hoverPreview}
                        onSelect={onSelectDoc}
                        onMove={canMove && doc.syncStatus === 'synced' ? setMoving : undefined}
                        onDelete={
                          !props.readOnly && doc.syncStatus === 'synced' ? onDeleteDoc : undefined
                        }
                        onCopyText={onCopyText}
                        onReparse={
                          !props.readOnly && doc.syncStatus === 'synced' ? onReparseDoc : undefined
                        }
                      />
                    );
                  })}
                </section>
              ))
            )}
          </div>

          <SidebarFooter
            signedOut={signedOut}
            syncStatus={syncStatus}
            instanceName={settings?.instanceName}
            syncing={syncing}
            onOpenSettings={onOpenSettings}
            onSyncNow={onSyncNow}
            conflicts={counts.conflicts}
          />
        </aside>
      )}
      {moving && canMove && (
        <MoveDocumentDialog
          doc={moving}
          folders={folders}
          onMove={canMove}
          onClose={() => setMoving(null)}
        />
      )}
      {recycleOpen && props.onRestored && (
        <RecycleBin
          readOnly={Boolean(props.readOnly)}
          onRestored={props.onRestored}
          onClose={() => setRecycleOpen(false)}
        />
      )}
    </>
  );
}
