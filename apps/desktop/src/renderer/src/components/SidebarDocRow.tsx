import {
  ArrowCounterClockwiseIcon,
  ArrowSquareOutIcon,
  ClockIcon,
  CopyIcon,
  FolderIcon,
  TagIcon,
  TextTIcon,
  TrashIcon,
} from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import type { DesktopDocSummaryDto } from '../../../shared/ipc.js';
import { useSidebarPreview } from './SidebarPreview.js';
import { documentKinds, sourceHost } from './document-kind.js';
import { formatDocFullTime, formatDocRelativeTime } from '../utils/doc-time.js';
import { canReparseDocSummary } from '../utils/reparse.js';
import { Button, ContextMenu, Dialog, DropdownMenu, type MenuAction } from './ui/index.js';
import styles from './SidebarDocRow.module.css';

interface SidebarDocRowProps {
  readonly doc: DesktopDocSummaryDto;
  readonly isActive: boolean;
  readonly hoverPreview: boolean;
  readonly onSelect: (id: string) => void;
  readonly onMove?: (doc: DesktopDocSummaryDto) => void;
  readonly onDelete?: (id: string) => void;
  readonly onCopyText?: (text: string, label: string) => void;
  readonly onReparse?: (id: string) => void;
}

export function SidebarDocRow(props: SidebarDocRowProps): JSX.Element {
  const { doc, isActive, hoverPreview, onSelect, onDelete, onCopyText, onReparse } = props;
  const [contextOpen, setContextOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { icon: Icon, label } = documentKinds[doc.kind];
  const {
    rowProps,
    buttonProps,
    card,
    hide: hidePreviewNow,
  } = useSidebarPreview(hoverPreview, contextOpen || menuOpen || confirmDelete, doc.title, [
    [Icon, '类型与来源', [label, sourceHost(doc.sourceUrl)].filter(Boolean).join(' · ')],
    [ClockIcon, '更新时间', '更新于 ' + formatDocFullTime(doc.updatedAt)],
    [TextTIcon, '字数', doc.wordCount.toLocaleString('zh-CN') + ' 字'],
    [TagIcon, '标签', doc.tags.slice(0, 4).join('、')],
  ]);
  const relativeTime = formatDocRelativeTime(doc.updatedAt);

  const primaryActions: MenuAction[] = [
    {
      label: '打开文档',
      icon: ArrowSquareOutIcon,
      onSelect: () => onSelect(doc.id),
    },
  ];
  if (doc.sourceUrl && onCopyText) {
    const url = doc.sourceUrl;
    primaryActions.push({
      label: '复制来源链接',
      icon: CopyIcon,
      onSelect: () => onCopyText(url, '来源链接'),
    });
  }
  if (props.onMove) {
    primaryActions.push({
      label: '移动到文件夹…',
      icon: FolderIcon,
      onSelect: () => {
        hidePreviewNow();
        props.onMove?.(doc);
      },
    });
  }
  if (onReparse && canReparseDocSummary(doc)) {
    primaryActions.push({
      label: '重新解析...',
      icon: ArrowCounterClockwiseIcon,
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
          icon: TrashIcon,
          danger: true,
          onSelect: () => {
            hidePreviewNow();
            setConfirmDelete(true);
          },
        },
      ]
    : [];
  const menuGroups = [primaryActions, dangerActions];

  return (
    <>
      <ContextMenu
        groups={menuGroups}
        label={'「' + doc.title + '」操作菜单'}
        onOpenChange={setContextOpen}
      >
        <div
          {...rowProps}
          className={styles.row}
          data-active={isActive || undefined}
          data-menu-open={menuOpen || contextOpen || undefined}
        >
          <button
            {...buttonProps}
            type="button"
            className={styles.rowMain}
            aria-current={isActive ? 'page' : undefined}
            title={hoverPreview ? undefined : doc.title}
            onClick={() => {
              hidePreviewNow();
              onSelect(doc.id);
            }}
          >
            <Icon size={16} className={styles.icon} aria-hidden="true" />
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
              <DropdownMenu
                side="right"
                onOpenChange={setMenuOpen}
                label={`「${doc.title}」更多操作`}
                groups={menuGroups}
              />
            </div>
          </div>
        </div>
      </ContextMenu>
      {card}

      {confirmDelete && onDelete && (
        <Dialog label="删除条目" onClose={() => setConfirmDelete(false)}>
          <div className={styles.confirm}>
            <h2>删除「{doc.title}」？</h2>
            <p>文档将移入回收站，30 天内可恢复。</p>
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
