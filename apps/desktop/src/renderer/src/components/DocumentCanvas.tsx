import type { MediaAsset } from '@clipopo/shared';
import { AlertTriangle, Check, Code2, Eye, Plus, Save } from 'lucide-react';
import { useMemo, useRef, useState, type JSX, type RefObject } from 'react';
import type { DesktopDocDto, DesktopSettingsDto } from '../../../shared/ipc.js';
import {
  useMarkdownDocumentEditor,
  type EditorSaveStatus,
} from '../hooks/useMarkdownDocumentEditor.js';
import { domainLabelFromUrl, extractMarkdownHeadings } from '../utils/markdown.js';
import { DocumentPropertiesCard } from './DocumentPropertiesCard.js';
import { MarkdownDocumentEditor } from './editor/MarkdownDocumentEditor.js';

export interface DocumentCanvasProps {
  readonly doc: DesktopDocDto | null;
  readonly settings: DesktopSettingsDto | null;
  readonly wideMode: boolean;
  readonly editMode: boolean;
  readonly onAutoSave: (docId: string, title: string, contentMd: string) => Promise<boolean>;
  readonly onExitEdit: () => void;
  readonly onUpdateTags: (tags: string[]) => void;
  readonly onOpenCapture: () => void;
  readonly onError?: (message: string) => void;
  readonly flushRef?: RefObject<(() => Promise<boolean>) | null>;
}

const EMPTY_MEDIA: readonly MediaAsset[] = [];

function scrollToHeading(id: string): void {
  const el = document.getElementById(id);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function saveStatusLabel(status: EditorSaveStatus): string {
  switch (status) {
    case 'saving':
      return '正在保存...';
    case 'dirty':
      return '有未保存更改';
    case 'saved':
      return '已自动保存';
    case 'error':
      return '保存失败';
    case 'idle':
      return '已同步本地';
  }
}

export function DocumentCanvas(props: DocumentCanvasProps): JSX.Element {
  const {
    doc,
    settings,
    wideMode,
    editMode,
    onAutoSave,
    onExitEdit,
    onUpdateTags,
    onOpenCapture,
    onError,
    flushRef,
  } = props;

  const [sourceView, setSourceView] = useState(false);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const effectiveSourceView = editMode && sourceView;

  const {
    editor,
    draftTitle,
    draftContent,
    saveStatus,
    slashState,
    slashItems,
    setDraftTitle,
    setDraftContentFromSource,
    syncSourceToEditor,
    flushSave,
    executeSlashCommand,
  } = useMarkdownDocumentEditor({
    docId: doc?.id ?? null,
    docTitle: doc?.title ?? '',
    docContentMd: doc?.contentMd ?? '',
    editable: editMode && !effectiveSourceView,
    sourceView: effectiveSourceView,
    onSave: onAutoSave,
    onPickImages: () => imageInputRef.current?.click(),
    onError,
    flushRef,
  });

  const mediaById = useMemo(
    () => new Map((doc?.mediaManifest ?? EMPTY_MEDIA).map((item) => [item.id, item])),
    [doc?.mediaManifest],
  );
  const activeMarkdown = editMode ? draftContent : (doc?.contentMd ?? '');
  const headings = useMemo(() => extractMarkdownHeadings(activeMarkdown), [activeMarkdown]);

  if (!doc) {
    return (
      <div className="canvas-scroll">
        <div
          className="canvas-inner"
          style={{ paddingTop: 96, textAlign: 'center', color: 'var(--muted)' }}
        >
          <h2 style={{ fontSize: 18, color: 'var(--text)', marginBottom: 8 }}>还没有剪藏或笔记</h2>
          <p style={{ fontSize: 13, marginBottom: 18 }}>
            点击左上角「采集 / 新建」，体验两阶段 DOM 清洗与跨设备 CAS 同步。
          </p>
          <button type="button" className="primary-btn" onClick={onOpenCapture}>
            <Plus size={14} />
            <span>开始第一篇采集</span>
          </button>
        </div>
      </div>
    );
  }

  const domain = domainLabelFromUrl(doc.sourceUrl, doc.kind);

  function handleToggleSourceView(): void {
    if (effectiveSourceView) {
      syncSourceToEditor(draftContent);
      setSourceView(false);
      return;
    }
    setSourceView(true);
  }

  async function handleFinishEdit(): Promise<void> {
    if (effectiveSourceView) {
      syncSourceToEditor(draftContent);
    }
    await flushSave();
    setSourceView(false);
    onExitEdit();
  }

  return (
    <div className="canvas-scroll">
      {headings.length > 0 && (
        <div className="mini-toc">
          <div className="mini-toc-dashes">
            {headings.map((h) => (
              <div key={h.id} className="mini-toc-dash" style={{ width: h.level <= 2 ? 14 : 8 }} />
            ))}
          </div>
          <div className="mini-toc-popover">
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 6 }}>
              文档目录
            </div>
            {headings.map((h) => (
              <button
                key={h.id}
                type="button"
                className="menu-item"
                style={{ paddingLeft: h.level === 3 ? 18 : 8 }}
                onClick={() => scrollToHeading(h.id)}
              >
                <span
                  style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {h.text}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={`canvas-inner ${wideMode ? 'wide' : ''}`}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <span className="domain-badge">{domain.badge}</span>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
            {domain.label}
            {doc.author ? ` · ${doc.author}` : ''}
          </span>
        </div>

        {editMode ? (
          <input
            type="text"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            style={{
              width: '100%',
              fontSize: 28,
              fontWeight: 700,
              border: 'none',
              borderBottom: '1px solid var(--border)',
              background: 'transparent',
              padding: '4px 0',
              outline: 'none',
            }}
          />
        ) : (
          <h1 style={{ fontSize: 28, fontWeight: 700, lineHeight: 1.28, margin: '4px 0 0' }}>
            {doc.title}
          </h1>
        )}

        <DocumentPropertiesCard doc={doc} settings={settings} onUpdateTags={onUpdateTags} />

        {doc.syncStatus === 'conflict' && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '10px 14px',
              borderRadius: 10,
              border: '1px solid var(--danger)',
              background: 'rgba(220, 38, 38, 0.08)',
              marginBottom: 20,
              fontSize: 12,
            }}
          >
            <AlertTriangle size={15} color="var(--danger)" />
            <span>
              这是一份多端同步冲突保留副本（已标记为 local_only），请人工比对后决定保留或删除。
            </span>
          </div>
        )}

        {editMode && (
          <div className="editor-status-bar">
            <span className={`editor-save-indicator is-${saveStatus}`}>
              {saveStatus === 'saved' && <Check size={12} />}
              <span>{saveStatusLabel(saveStatus)}</span>
              <span className="editor-shortcut-hint">· 支持 `/` 菜单、粘贴图片与 Ctrl+S</span>
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="pill-btn"
                onClick={handleToggleSourceView}
                title="在可视化编辑与纯 Markdown 源码之间切换"
              >
                {effectiveSourceView ? <Eye size={12} /> : <Code2 size={12} />}
                <span>{effectiveSourceView ? '可视化编辑' : '源码视图'}</span>
              </button>
              <button
                type="button"
                className="pill-btn"
                onClick={() => void flushSave()}
                disabled={saveStatus === 'saving'}
                title="立即保存 (Ctrl+S)"
              >
                <Save size={12} />
                <span>保存</span>
              </button>
              <button type="button" className="primary-btn" onClick={() => void handleFinishEdit()}>
                <span>完成编辑</span>
              </button>
            </div>
          </div>
        )}

        {effectiveSourceView ? (
          <div className="editor-source-shell">
            <textarea
              className="editor-source-textarea"
              value={draftContent}
              onChange={(e) => setDraftContentFromSource(e.target.value)}
              rows={24}
              placeholder="输入 Markdown 源码（支持 blob:// 与 media:// 引用）..."
            />
          </div>
        ) : (
          <MarkdownDocumentEditor
            editor={editor}
            mediaById={mediaById}
            slashState={slashState}
            slashItems={slashItems}
            fileInputRef={imageInputRef}
            onExecuteSlashCommand={executeSlashCommand}
            onUploadError={onError}
          />
        )}
      </div>
    </div>
  );
}
