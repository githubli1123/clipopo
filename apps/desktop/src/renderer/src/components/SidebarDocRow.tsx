import { Copy, ExternalLink, FileText, Film, Globe, RotateCcw, Trash2 } from 'lucide-react';
import { useId, useRef, useState, type JSX, type MouseEvent } from 'react';
import type { DesktopDocSummaryDto } from '../../../shared/ipc.js';
import { useDocPreview } from '../hooks/useDocPreview.js';
import { useSidePreview } from '../hooks/useSidePreview.js';
import { useHoverPreviewState } from '../hooks/useWorkspaceEffects.js';
import { formatDocFullTime, formatDocRelativeTime } from '../utils/doc-time.js';
import { domainLabelFromUrl } from '../utils/markdown.js';
import { canReparseDocSummary } from '../utils/reparse.js';
import { SidebarContextMenu } from './SidebarContextMenu.js';
import { Button, Dialog, DropdownMenu, IconButton, type MenuAction } from './ui/index.js';
import styles from './SidebarDocRow.module.css';

interface SidebarDocRowProps {
  readonly doc: DesktopDocSummaryDto;
  readonly isActive: boolean;
  readonly hoverPreview: boolean;
  readonly excerpt?: string;
  readonly onSelect: (id: string) => void;
  readonly onDelete?: (id: string) => void;
  readonly onCopyText?: (text: string, label: string) => void;
  readonly onReparse?: (id: string) => void;
}

function docIcon(kind: DesktopDocSummaryDto['kind']) {
  if (kind === 'article_clip') return Globe;
  if (kind === 'video_note') return Film;
  return FileText;
}

function docKindText(kind: DesktopDocSummaryDto['kind']): string {
  if (kind === 'article_clip') return '网页剪藏';
  if (kind === 'video_note') return '视频笔记';
  return '笔记';
}

export function SidebarDocRow(props: SidebarDocRowProps): JSX.Element {
  const { doc, isActive, hoverPreview, excerpt, onSelect, onDelete, onCopyText, onReparse } = props;
  const rowRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const preview = useHoverPreviewState(hoverPreview, Boolean(contextMenu) || confirmDelete);
  const { previewOpen, hideNow: hidePreviewNow } = preview;

  const previewId = useId();
  const showPreview = previewOpen && hoverPreview && !contextMenu && !confirmDelete;
  const summary = useDocPreview(doc, showPreview, isActive, excerpt);
  useSidePreview(showPreview, rowRef, previewRef, hidePreviewNow);

  const Icon = docIcon(doc.kind);
  const domain = domainLabelFromUrl(doc.sourceUrl, doc.kind);
  const relativeTime = formatDocRelativeTime(doc.updatedAt);

  const primaryActions: MenuAction[] = [
    {
      label: '打开文档',
      icon: ExternalLink,
      onSelect: () => onSelect(doc.id),
    },
  ];
  if (doc.sourceUrl && onCopyText) {
    const url = doc.sourceUrl;
    primaryActions.push({
      label: '复制来源链接',
      icon: Copy,
      onSelect: () => onCopyText(url, '来源链接'),
    });
  }
  if (onReparse && canReparseDocSummary(doc)) {
    primaryActions.push({
      label: '重新解析...',
      icon: RotateCcw,
      onSelect: () => {
        hidePreviewNow();
        onReparse(doc.id);
      },
    });
  }
  const dangerActions: MenuAction[] = onDelete
    ? [
        {
          label: '删除条目',
          icon: Trash2,
          danger: true,
          onSelect: () => {
            hidePreviewNow();
            setConfirmDelete(true);
          },
        },
      ]
    : [];
  const menuGroups = [primaryActions, dangerActions];

  function handleContextMenu(event: MouseEvent<HTMLDivElement>): void {
    event.preventDefault();
    event.stopPropagation();
    hidePreviewNow();
    setContextMenu({ x: event.clientX, y: event.clientY });
  }

  return (
    <>
      <div
        ref={rowRef}
        className={styles.row}
        data-active={isActive || undefined}
        data-menu-open={Boolean(contextMenu) || undefined}
        onPointerEnter={(e) => {
          if (!e.buttons && e.pointerType !== 'touch') preview.scheduleShow();
        }}
        onPointerLeave={preview.scheduleHide}
        onPointerDown={hidePreviewNow}
        onContextMenu={handleContextMenu}
      >
        <button
          type="button"
          className={styles.rowMain}
          aria-current={isActive ? 'page' : undefined}
          title={hoverPreview ? undefined : doc.title}
          aria-describedby={showPreview ? previewId : undefined}
          onClick={() => {
            hidePreviewNow();
            onSelect(doc.id);
          }}
          onFocus={(event) => {
            if (event.currentTarget.matches(':focus-visible')) {
              preview.showNow();
            }
          }}
          onBlur={preview.scheduleHide}
        >
          <Icon size={15} strokeWidth={1.6} className={styles.icon} aria-hidden="true" />
          <span className={styles.title}>
            {doc.syncStatus === 'conflict' && <span className={styles.conflictTag}>[冲突]</span>}
            {doc.title}
          </span>
        </button>

        <div className={styles.trailing}>
          <span className={styles.time}>{relativeTime}</span>
          <div
            className={styles.rowActions}
            onPointerEnter={hidePreviewNow}
            onClick={(e) => e.stopPropagation()}
          >
            {onDelete && (
              <IconButton
                size="small"
                icon={Trash2}
                label={`删除「${doc.title}」`}
                onClick={(event) => {
                  event.stopPropagation();
                  hidePreviewNow();
                  setConfirmDelete(true);
                }}
              />
            )}
            <DropdownMenu label={`「${doc.title}」更多操作`} groups={menuGroups} />
          </div>
        </div>
      </div>

      {showPreview && (
        <div
          ref={previewRef}
          id={previewId}
          popover="manual"
          className={styles.preview}
          role="tooltip"
          onPointerEnter={preview.keepOpen}
          onPointerLeave={preview.scheduleHide}
        >
          <div className={styles.previewTitle}>{doc.title}</div>
          <div className={styles.previewMeta}>
            <span>{docKindText(doc.kind)}</span>
            {doc.kind !== 'note' && domain.label && <span>{domain.label}</span>}
            {doc.author && <span>{doc.author}</span>}
            <span>{doc.wordCount} 字</span>
            <span>{formatDocFullTime(doc.updatedAt)}</span>
          </div>
          {summary && <p className={styles.previewExcerpt}>{summary}</p>}
          {doc.tags.length > 0 && (
            <div className={styles.previewTags}>
              {doc.tags.slice(0, 4).map((tag) => (
                <span key={tag} className={styles.previewTag}>
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {contextMenu && (
        <SidebarContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          label={`「${doc.title}」操作菜单`}
          groups={menuGroups}
          onClose={() => setContextMenu(null)}
        />
      )}

      {confirmDelete && onDelete && (
        <Dialog label="删除条目" onClose={() => setConfirmDelete(false)}>
          <div className={styles.confirm}>
            <h2>删除「{doc.title}」？</h2>
            <p>该条目将从资料库中移除。删除后无法在此处撤销。</p>
            <div className={styles.confirmActions}>
              <Button data-initial-focus onClick={() => setConfirmDelete(false)}>
                取消
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmDelete(false);
                  onDelete(doc.id);
                }}
              >
                确认删除
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
