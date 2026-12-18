import type { MediaAsset } from '@clipopo/shared';
import { AlertTriangle, Check, Code2, Eye, Save } from 'lucide-react';
import { useRef, type JSX, type RefObject } from 'react';
import {
  useMarkdownDocumentEditor,
  type EditorSaveStatus,
} from '../../hooks/useMarkdownDocumentEditor.js';
import type { MarkdownHeading } from '../../markdown-codec/index.js';
import type { DesktopDocDto } from '../../../../shared/ipc.js';
import { DocumentErrorBoundary } from '../DocumentErrorBoundary.js';
import { MarkdownDocumentEditor } from './MarkdownDocumentEditor.js';

export interface EditorPanelProps {
  readonly doc: DesktopDocDto;
  readonly mediaById: ReadonlyMap<string, MediaAsset>;
  readonly sourceView: boolean;
  readonly onToggleSourceView: () => void;
  readonly onAutoSave: (docId: string, title: string, contentMd: string) => Promise<boolean>;
  readonly onExitEdit: () => void;
  readonly onError?: (message: string) => void;
  readonly flushRef?: RefObject<(() => Promise<boolean>) | null>;
  readonly onHeadingsChange: (headings: readonly MarkdownHeading[]) => void;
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

/** 编辑态面板：标题输入 + 状态栏 + 可视化编辑器（源码视图下仅 CSS 隐藏，保留 Undo 历史）。 */
export function EditorPanel(props: EditorPanelProps): JSX.Element | null {
  const { doc, mediaById, sourceView, onToggleSourceView, onExitEdit, onHeadingsChange } = props;
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const {
    editor,
    draftTitle,
    draftContent,
    saveStatus,
    slashState,
    slashItems,
    setDraftTitle,
    setDraftContentFromSource,
    syncEditorFromSource,
    flushSave,
    executeSlashCommand,
  } = useMarkdownDocumentEditor({
    docId: doc.id,
    docTitle: doc.title,
    docContentMd: doc.contentMd,
    sourceView,
    onSave: props.onAutoSave,
    onPickImages: () => imageInputRef.current?.click(),
    onError: props.onError,
    onHeadingsChange,
    flushRef: props.flushRef,
  });

  async function handleFinishEdit(): Promise<void> {
    syncEditorFromSource();
    // 保存失败（状态栏已显示"保存失败"）时留在编辑态，避免卸载编辑器丢稿。
    if (!(await flushSave())) {
      return;
    }
    onExitEdit();
  }

  return (
    <>
      <input
        type="text"
        value={draftTitle}
        onChange={(e) => setDraftTitle(e.target.value)}
        aria-label="文档标题"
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
            onClick={onToggleSourceView}
            title="在可视化编辑与纯 Markdown 源码之间切换"
          >
            {sourceView ? <Eye size={12} /> : <Code2 size={12} />}
            <span>{sourceView ? '可视化编辑' : '源码视图'}</span>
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

      {sourceView ? (
        <div className="editor-source-shell">
          <textarea
            className="editor-source-textarea"
            value={draftContent}
            onChange={(e) => setDraftContentFromSource(e.target.value)}
            rows={24}
            placeholder="输入 Markdown 源码（支持 blob:// 与 media:// 引用）..."
          />
        </div>
      ) : null}

      <div hidden={sourceView}>
        <DocumentErrorBoundary contentMd={doc.contentMd}>
          <MarkdownDocumentEditor
            editor={editor}
            mediaById={mediaById}
            slashState={slashState}
            slashItems={slashItems}
            fileInputRef={imageInputRef}
            onExecuteSlashCommand={executeSlashCommand}
            onUploadError={props.onError}
          />
        </DocumentErrorBoundary>
      </div>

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
            marginTop: 16,
            fontSize: 12,
          }}
        >
          <AlertTriangle size={15} color="var(--danger)" />
          <span>
            这是一份多端同步冲突保留副本（已标记为 local_only），请人工比对后决定保留或删除。
          </span>
        </div>
      )}
    </>
  );
}
