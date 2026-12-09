import {
  Check,
  Copy,
  Eye,
  Moon,
  MoreHorizontal,
  PanelLeftOpen,
  PanelRight,
  Pencil,
  Shield,
  Sun,
  Trash2,
} from 'lucide-react';
import { useState, type JSX } from 'react';
import type { DesktopDocDto } from '../../../shared/ipc.js';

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
  readonly onToggleSyncPolicy: () => void;
  readonly onDeleteDoc: () => void;
  readonly onCopyText: (text: string, label: string) => void;
}

function syncBadgeText(doc: DesktopDocDto): { readonly label: string; readonly color: string } {
  if (doc.syncStatus === 'conflict') {
    return { label: '冲突副本', color: 'var(--danger)' };
  }
  if (doc.syncPolicy === 'local_only' || doc.syncStatus === 'local') {
    return { label: '仅本地', color: 'var(--warning)' };
  }
  if (doc.syncStatus === 'pending_upload' || doc.syncStatus === 'pending_cloud_revoke') {
    return { label: '待同步', color: 'var(--accent)' };
  }
  return { label: `已同步 v${doc.baseVersion}`, color: 'var(--success)' };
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
    onToggleSyncPolicy,
    onDeleteDoc,
    onCopyText,
  } = props;

  const [menuOpen, setMenuOpen] = useState(false);

  const badge = doc ? syncBadgeText(doc) : null;
  const kindLabel = doc?.kind === 'note' ? '笔记' : doc?.kind === 'video_note' ? '视频' : '剪藏';

  return (
    <header className="header-bar">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        {sidebarCollapsed && (
          <button type="button" className="icon-btn" onClick={onExpandSidebar} title="展开侧边栏">
            <PanelLeftOpen size={16} />
          </button>
        )}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            color: 'var(--muted)',
            minWidth: 0,
          }}
        >
          <span>资源库</span>
          {doc && (
            <>
              <span>/</span>
              <span>{kindLabel}</span>
              <span>/</span>
              <span
                style={{
                  color: 'var(--text)',
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {doc.title}
              </span>
            </>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        {badge && (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 999,
              border: '1px solid var(--border)',
              fontSize: 12,
              color: 'var(--muted)',
            }}
          >
            <span className="status-dot" style={{ background: badge.color }} />
            <span>{badge.label}</span>
          </span>
        )}

        {doc && (
          <button type="button" className="pill-btn" onClick={onToggleEditMode}>
            {editMode ? <Eye size={13} /> : <Pencil size={13} />}
            <span>{editMode ? '阅读' : '编辑'}</span>
          </button>
        )}

        <button
          type="button"
          className="icon-btn"
          onClick={onToggleTheme}
          title={theme === 'light' ? '切换深色主题' : '切换浅色主题'}
        >
          {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
        </button>

        {doc && (
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setMenuOpen((prev) => !prev)}
              title="更多操作"
            >
              <MoreHorizontal size={16} />
            </button>

            {menuOpen && (
              <div className="dropdown-menu">
                {doc.sourceUrl && (
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      onCopyText(doc.sourceUrl ?? '', '来源链接');
                      setMenuOpen(false);
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Copy size={13} />
                      <span>复制来源链接</span>
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    onCopyText(doc.contentMd, 'Markdown 正文');
                    setMenuOpen(false);
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Copy size={13} />
                    <span>复制 Markdown</span>
                  </span>
                </button>

                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    onToggleSyncPolicy();
                    setMenuOpen(false);
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Shield size={13} />
                    <span>
                      {doc.syncPolicy === 'local_only' ? '切换为云同步' : '设为仅本地 (local_only)'}
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    onToggleWideMode();
                    setMenuOpen(false);
                  }}
                >
                  <span>宽屏阅读模式</span>
                  {wideMode && <Check size={13} color="var(--accent)" />}
                </button>

                <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />

                <button
                  type="button"
                  className="menu-item"
                  style={{ color: 'var(--danger)' }}
                  onClick={() => {
                    onDeleteDoc();
                    setMenuOpen(false);
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Trash2 size={13} />
                    <span>删除条目</span>
                  </span>
                </button>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          className="icon-btn"
          style={
            inspectorOpen ? { background: 'var(--surface-hover)', color: 'var(--text)' } : undefined
          }
          onClick={onToggleInspector}
          title="大纲与同步信息"
        >
          <PanelRight size={16} />
        </button>
      </div>
    </header>
  );
}
