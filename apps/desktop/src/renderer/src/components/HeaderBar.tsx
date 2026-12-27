import {
  ArrowUpCircle,
  Columns2,
  Copy,
  Eye,
  Moon,
  PanelLeftOpen,
  PanelRight,
  Pencil,
  Sun,
  Trash2,
} from 'lucide-react';
import { useState, type JSX } from 'react';
import type { ReadyUpdateView } from '../hooks/useAppUpdate.js';
import { syncBadgeText } from './sync-status.js';
import type { DesktopDocDto } from '../../../shared/ipc.js';

import { Button, Dialog, DropdownMenu, IconButton, type MenuAction } from './ui/index.js';
import styles from './HeaderBar.module.css';

interface HeaderBarProps {
  readonly doc: DesktopDocDto | null;
  readonly sidebarCollapsed: boolean;
  readonly inspectorOpen: boolean;
  readonly wideMode: boolean;
  readonly editMode: boolean;
  readonly theme: 'light' | 'dark';
  readonly onExpandSidebar: () => void;
  readonly onToggleInspector: () => void;
  readonly onToggleWideMode: () => void;
  readonly onToggleEditMode: () => void;
  readonly onToggleTheme: () => void;
  readonly onDeleteDoc: () => void;
  readonly onCopyText: (text: string, label: string) => void;
  readonly readyUpdate?: ReadyUpdateView | null;
  readonly applyingUpdate?: boolean;
  readonly onApplyUpdate?: () => void;
}

export function HeaderBar(props: HeaderBarProps): JSX.Element {
  const {
    doc,
    sidebarCollapsed,
    inspectorOpen,
    wideMode,
    editMode,
    theme,
    onExpandSidebar,
    onToggleInspector,
    onToggleWideMode,
    onToggleEditMode,
    onToggleTheme,
    onDeleteDoc,
    onCopyText,
    readyUpdate,
    applyingUpdate,
    onApplyUpdate,
  } = props;

  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const badge = doc ? syncBadgeText(doc) : null;
  const kindLabel = doc?.kind === 'note' ? '笔记' : doc?.kind === 'video_note' ? '视频' : '剪藏';

  const copy: MenuAction[] = [];
  if (doc) {
    const source = doc.sourceUrl;
    if (source)
      copy.push({
        label: '复制来源链接',
        icon: Copy,
        onSelect: () => onCopyText(source, '来源链接'),
      });
    copy.push({
      label: '复制 Markdown',
      icon: Copy,
      onSelect: () => onCopyText(doc.contentMd, 'Markdown 正文'),
    });
  }
  return (
    <header className="header-bar">
      <div className={styles.crumbs}>
        {sidebarCollapsed && (
          <IconButton icon={PanelLeftOpen} onClick={onExpandSidebar} label="展开侧边栏" />
        )}
        <span>资源库</span>
        {doc && (
          <>
            <span>/</span>
            <span>{kindLabel}</span>
            <span>/</span>
            <strong title={doc.title}>{doc.title}</strong>
          </>
        )}
      </div>
      <div className={styles.actions}>
        {readyUpdate && onApplyUpdate && (
          <button
            type="button"
            className="update-pill-btn"
            disabled={applyingUpdate}
            onClick={onApplyUpdate}
            title={
              readyUpdate.notes?.trim()
                ? `更新到 v${readyUpdate.version}\n${readyUpdate.notes.trim()}`
                : `更新到 v${readyUpdate.version}`
            }
          >
            <ArrowUpCircle size={13} />
            <span>{applyingUpdate ? '正在更新...' : `更新 v${readyUpdate.version}`}</span>
          </button>
        )}

        {badge && (
          <span
            className={styles.status}
            data-normal={doc?.syncStatus === 'synced' || doc?.syncStatus === 'local'}
          >
            <span className="status-dot" style={{ background: badge.color }} />
            {badge.label}
          </span>
        )}
        {doc && (
          <Button icon={editMode ? Eye : Pencil} onClick={onToggleEditMode}>
            {editMode ? '阅读' : '编辑'}
          </Button>
        )}
        <IconButton
          icon={theme === 'light' ? Moon : Sun}
          onClick={onToggleTheme}
          label={theme === 'light' ? '切换深色主题' : '切换浅色主题'}
        />
        {doc && (
          <DropdownMenu
            key={doc.id}
            label="更多操作"
            groups={[
              copy,
              [
                {
                  label: '宽屏阅读模式',
                  icon: Columns2,
                  checked: wideMode,
                  onSelect: onToggleWideMode,
                },
              ],
              [
                {
                  label: '删除条目',
                  icon: Trash2,
                  danger: true,
                  onSelect: () => setDeleteTarget(doc.id),
                },
              ],
            ]}
          />
        )}
        <IconButton
          icon={PanelRight}
          aria-pressed={inspectorOpen}
          onClick={onToggleInspector}
          label="大纲与同步信息"
        />
      </div>
      {doc && deleteTarget === doc.id && (
        <Dialog label="删除条目" onClose={() => setDeleteTarget(null)}>
          <div className={styles.confirm}>
            <h2>删除「{doc.title}」？</h2>
            <p>该条目将从资料库中移除。删除后无法在此处撤销。</p>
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
