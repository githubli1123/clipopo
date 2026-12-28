import type { MediaAsset } from '@clipopo/shared';
import {
  ArrowCounterClockwiseIcon,
  CheckIcon,
  CodeIcon,
  EyeIcon,
  FloppyDiskIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import { useRef, type JSX, type ReactNode, type RefObject } from 'react';
import {
  useMarkdownDocumentEditor,
  type EditorSaveStatus,
} from '../../hooks/useMarkdownDocumentEditor.js';
import { useAutoGrowTextarea } from '../../hooks/useReadingContinuity.js';
import type { MarkdownHeading } from '../../markdown-codec/index.js';
import { formatShortcut } from '../../utils/platform.js';
import type { DesktopDocDto } from '../../../../shared/ipc.js';
import { DocumentErrorBoundary } from '../DocumentErrorBoundary.js';
import { Button } from '../ui/index.js';
import { MarkdownDocumentEditor } from './MarkdownDocumentEditor.js';
import styles from './EditorPanel.module.css';

export interface EditorPanelProps {
  readonly doc: DesktopDocDto;
  readonly mediaById: ReadonlyMap<string, MediaAsset>;
  readonly metaSlot?: ReactNode;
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
      return '已保存到本机';
    case 'error':
      return '保存失败';
    case 'idle':
      return '已保存到本机';
  }
}

export function EditorPanel(props: EditorPanelProps): JSX.Element | null {
  const { doc, mediaById, metaSlot, sourceView, onToggleSourceView, onExitEdit, onHeadingsChange } =
    props;
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const titleRef = useRef<HTMLTextAreaElement | null>(null);

  const {
    editor,
    draftTitle,
    draftContent,
    saveStatus,
    slashState,
    slashItems,
    setDraftTitle,
    setDraftContentFromSource,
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

  useAutoGrowTextarea(titleRef, draftTitle);

  async function handleFinishEdit(): Promise<void> {
    if (!(await flushSave())) return;
    onExitEdit();
  }

  return (
    <>
      <textarea
        ref={titleRef}
        rows={1}
        value={draftTitle}
        onChange={(e) => setDraftTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            editor?.commands.focus('start');
          }
        }}
        aria-label="文档标题"
        className={styles.titleInput}
      />

      {metaSlot}

      <div className={styles.toolbar}>
        <span className={styles.status} data-state={saveStatus} role="status">
          {saveStatus === 'saved' && <CheckIcon size={14} aria-hidden="true" />}
          <span>{saveStatusLabel(saveStatus)}</span>
          <span className={styles.shortcut}>· / 插入 · {formatShortcut('⌘S', 'Ctrl+S')} 保存</span>
        </span>
        <div className={styles.actions}>
          <Button
            variant="ghost"
            icon={sourceView ? EyeIcon : CodeIcon}
            onClick={onToggleSourceView}
            title="在可视化编辑与纯 Markdown 源码之间切换"
          >
            {sourceView ? '可视化编辑' : '源码视图'}
          </Button>
          <Button
            variant="secondary"
            icon={FloppyDiskIcon}
            busy={saveStatus === 'saving'}
            onClick={() => void flushSave()}
            title={`立即保存 (${formatShortcut('⌘S', 'Ctrl+S')})`}
          >
            保存
          </Button>
          <Button variant="primary" onClick={() => void handleFinishEdit()}>
            完成编辑
          </Button>
        </div>
      </div>

      {saveStatus === 'error' && (
        <div className={styles.errorBanner} role="alert">
          <span className={styles.errorText}>
            <WarningIcon size={14} aria-hidden="true" />
            <span>保存失败，已保留当前草稿。</span>
          </span>
          <Button
            variant="secondary"
            icon={ArrowCounterClockwiseIcon}
            onClick={() => void flushSave()}
          >
            重新保存
          </Button>
        </div>
      )}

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
        <div className={styles.conflictBanner} role="alert">
          <WarningIcon size={16} aria-hidden="true" />
          <span>这是一份多端同步冲突保留副本（仅保存在本机），请人工比对后决定保留或删除。</span>
        </div>
      )}
    </>
  );
}
