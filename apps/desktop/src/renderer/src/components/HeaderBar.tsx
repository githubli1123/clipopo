import {
  ArrowCounterClockwiseIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ColumnsIcon,
  CopyIcon,
  EyeIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  PencilSimpleIcon,
  SidebarSimpleIcon,
  SunIcon,
  TrashIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import { useState, type JSX, type Ref } from 'react';
import type { HeaderUpdateView } from '../hooks/useAppUpdate.js';
import type { DesktopDocDto } from '../../../shared/ipc.js';
import { formatShortcut, isMacPlatform } from '../utils/platform.js';
import { canReparseDoc } from '../utils/reparse.js';
import { HeaderUpdateControl } from './HeaderUpdateControl.js';
import { Button, Dialog, DropdownMenu, IconButton, type MenuAction } from './ui/index.js';
import styles from './HeaderBar.module.css';

interface HeaderBarProps {
  readonly compact?: boolean;
  readonly readOnly?: boolean;
  readonly onRollback?: (id: string) => Promise<boolean>;
  readonly doc: DesktopDocDto | null;
  readonly sidebarCollapsed: boolean;
  readonly sidebarOverlay?: boolean;
  readonly sidebarWidth?: number;
  readonly inspectorOpen: boolean;
  readonly inspectorToggleRef?: Ref<HTMLButtonElement>;
  readonly wideMode: boolean;
  readonly editMode: boolean;
  readonly theme: 'light' | 'dark';
  readonly canGoBack?: boolean;
  readonly canGoForward?: boolean;
  readonly onExpandSidebar: () => void;
  readonly onToggleSidebar?: () => void;
  readonly onGoBack?: () => void;
  readonly onGoForward?: () => void;
  readonly onOpenSearch?: () => void;
  readonly onToggleInspector: () => void;
  readonly onToggleWideMode: () => void;
  readonly onToggleEditMode: () => void;
  readonly onToggleTheme: () => void;
  readonly onDeleteDoc: () => void;
  readonly onCopyText: (text: string, label: string) => void;
  readonly isReparsing?: boolean;
  readonly onOpenReparse?: () => void;
  readonly updateView?: HeaderUpdateView | null;
  readonly applyingUpdate?: boolean;
  readonly onApplyUpdate?: () => void;
}

export function HeaderBar(props: HeaderBarProps): JSX.Element {
  const {
    compact = false,
    doc,
    sidebarCollapsed,
    sidebarOverlay = false,
    sidebarWidth = 240,
    inspectorOpen,
    wideMode,
    editMode,
    theme,
    canGoBack = false,
    canGoForward = false,
    onExpandSidebar,
    onToggleSidebar,
    onGoBack,
    onGoForward,
    onOpenSearch,
    onToggleInspector,
    onToggleWideMode,
    onToggleEditMode,
    onToggleTheme,
    onDeleteDoc,
    onCopyText,
    isReparsing = false,
    onOpenReparse,
    updateView,
    applyingUpdate,
    onApplyUpdate,
  } = props;

  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const isMac = isMacPlatform();
  const isDockedOpen = !sidebarCollapsed && !sidebarOverlay;
  const kindLabel =
    doc?.kind === 'note' ? '笔记' : doc?.kind === 'video_note' ? '视频笔记' : '网页剪藏';

  const copyActions: MenuAction[] = [];
  if (doc) {
    const source = doc.sourceUrl;
    if (source) {
      copyActions.push({
        label: '复制来源链接',
        icon: CopyIcon,
        onSelect: () => onCopyText(source, '来源链接'),
      });
    }
    copyActions.push({
      label: '复制 Markdown',
      icon: CopyIcon,
      onSelect: () => onCopyText(doc.contentMd, 'Markdown 正文'),
    });
    if (doc.hasPreviousSnapshot && props.onRollback) {
      copyActions.push({
        label: '回退到上一版正文',
        icon: ArrowCounterClockwiseIcon,
        disabled: props.readOnly || editMode || isReparsing,
        onSelect: () => void props.onRollback?.(doc.id),
      });
    }
    if (!props.readOnly && onOpenReparse && canReparseDoc(doc)) {
      copyActions.push({
        label: isReparsing ? '正在重新解析...' : '重新解析...',
        icon: ArrowCounterClockwiseIcon,
        disabled: isReparsing,
        onSelect: onOpenReparse,
      });
    }
  }

  const showAbnormalBadge =
    doc?.syncStatus === 'conflict' || doc?.syncStatus === 'pending_cloud_revoke';

  const overflow: MenuAction[] = [];
  const foldNavigation = compact && !!doc;
  if (foldNavigation && onGoForward) {
    overflow.push({
      label: '前进',
      icon: ArrowRightIcon,
      disabled: !canGoForward,
      onSelect: onGoForward,
    });
  }
  if (foldNavigation && onOpenSearch) {
    overflow.push({ label: '搜索文档', icon: MagnifyingGlassIcon, onSelect: onOpenSearch });
  }
  const editLabel = editMode ? '阅读' : '编辑';
  const EditIcon = editMode ? EyeIcon : PencilSimpleIcon;
  const statusLabel = doc?.syncStatus === 'conflict' ? '旧版冲突副本' : '旧版移除请求未完成';

  return (
    <header className={styles.header} data-compact={compact || undefined}>
      <div
        className={styles.leftCluster}
        data-mac={isMac || undefined}
        data-docked={isDockedOpen || undefined}
        style={isDockedOpen ? { width: sidebarWidth } : undefined}
      >
        <div className={styles.navGroup}>
          <IconButton
            panel="left"
            icon={SidebarSimpleIcon}
            aria-pressed={isDockedOpen || sidebarOverlay}
            onClick={onToggleSidebar ?? onExpandSidebar}
            label={isDockedOpen || sidebarOverlay ? '收起侧边栏' : '展开侧边栏'}
          />
          {onGoBack && (
            <IconButton
              icon={ArrowLeftIcon}
              disabled={!canGoBack}
              onClick={onGoBack}
              label="后退"
              shortcut={formatShortcut('⌘[', 'Alt+←')}
            />
          )}
          {!foldNavigation && onGoForward && (
            <IconButton
              icon={ArrowRightIcon}
              disabled={!canGoForward}
              onClick={onGoForward}
              label="前进"
              shortcut={formatShortcut('⌘]', 'Alt+→')}
            />
          )}
        </div>
        {!foldNavigation && onOpenSearch && (
          <div className={styles.navGroup}>
            <IconButton
              icon={MagnifyingGlassIcon}
              onClick={onOpenSearch}
              label="搜索文档"
              shortcut={formatShortcut('⌘K', 'Ctrl+K')}
            />
          </div>
        )}
      </div>

      <div className={styles.mainZone}>
        <nav className={styles.crumbs} aria-label="当前位置">
          {doc ? (
            <>
              <span className={styles.crumbKind}>{kindLabel}</span>
              <span className={styles.crumbSep} aria-hidden="true">
                /
              </span>
              <strong title={doc.title}>{doc.title}</strong>
            </>
          ) : (
            <span className={styles.crumbKind}>资源库</span>
          )}
        </nav>

        <div className={styles.actions}>
          {updateView && onApplyUpdate && (
            <HeaderUpdateControl
              view={updateView}
              compact={compact}
              applyingUpdate={applyingUpdate}
              onApplyUpdate={onApplyUpdate}
            />
          )}

          {showAbnormalBadge && (
            <span
              className={styles.alertBadge}
              title={compact ? statusLabel : undefined}
              data-tone={doc.syncStatus === 'conflict' ? 'danger' : 'warning'}
            >
              <WarningIcon size={14} aria-hidden="true" />
              <span className={compact ? 'sr-only' : undefined}>{statusLabel}</span>
            </span>
          )}

          {doc &&
            (compact ? (
              <IconButton
                label={editLabel}
                icon={EditIcon}
                disabled={props.readOnly && !editMode}
                onClick={onToggleEditMode}
              />
            ) : (
              <Button
                variant="ghost"
                icon={EditIcon}
                disabled={props.readOnly && !editMode}
                onClick={onToggleEditMode}
              >
                {editLabel}
              </Button>
            ))}

          {doc && (
            <DropdownMenu
              key={doc.id}
              label="更多操作"
              groups={[
                overflow,
                copyActions,
                [
                  {
                    label: '宽屏阅读模式',
                    icon: ColumnsIcon,
                    checked: wideMode,
                    onSelect: onToggleWideMode,
                  },
                  {
                    label: theme === 'light' ? '切换深色主题' : '切换浅色主题',
                    icon: theme === 'light' ? MoonIcon : SunIcon,
                    onSelect: onToggleTheme,
                  },
                ],
                [
                  {
                    label: '删除条目',
                    icon: TrashIcon,
                    danger: true,
                    disabled: props.readOnly,
                    onSelect: () => setDeleteTarget(doc.id),
                  },
                ],
              ]}
            />
          )}

          {!doc && (
            <IconButton
              icon={theme === 'light' ? MoonIcon : SunIcon}
              onClick={onToggleTheme}
              label={theme === 'light' ? '切换深色主题' : '切换浅色主题'}
            />
          )}

          <span className={styles.divider} aria-hidden="true" />

          <IconButton
            ref={props.inspectorToggleRef}
            aria-controls={inspectorOpen ? 'document-inspector' : undefined}
            panel="right"
            icon={SidebarSimpleIcon}
            aria-pressed={inspectorOpen}
            onClick={onToggleInspector}
            label="大纲与文档信息"
          />
        </div>
      </div>

      {doc && deleteTarget === doc.id && (
        <Dialog label="删除条目" onClose={() => setDeleteTarget(null)}>
          <div className={styles.confirm}>
            <h2>删除「{doc.title}」？</h2>
            <p>文档将移入回收站，30 天内可恢复。</p>
            <div className={styles.actions}>
              <Button data-initial-focus onClick={() => setDeleteTarget(null)}>
                取消
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setDeleteTarget(null);
                  onDeleteDoc();
                }}
              >
                确认删除
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </header>
  );
}
