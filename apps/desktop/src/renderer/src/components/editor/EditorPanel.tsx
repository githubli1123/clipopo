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
import type { SaveDraft } from '../../hooks/clipopoAppActions.js';
import { useVersionedDraft } from '../../hooks/useVersionedDraft.js';
import { DraftConflictDialog } from './DraftConflictDialog.js';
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
  readonly onAutoSave: SaveDraft;
  readonly readOnly: boolean;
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
      return '已保存到云端';
    case 'error':
      return '保存失败';
    case 'idle':
      return '已保存到云端';
  }
}

export function EditorPanel(props: EditorPanelProps): JSX.Element | null {
  const { doc, mediaById, metaSlot, sourceView, onToggleSourceView, onExitEdit, onHeadingsChange } =
    props;
  const draft = useVersionedDraft(doc, props.readOnly, props.onAutoSave);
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
    readOnly: props.readOnly,
    onSave: draft.save,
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
        readOnly={props.readOnly}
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
            disabled={props.readOnly}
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

      <DraftConflictDialog draft={draft} readOnly={props.readOnly} flush={flushSave} />
      {saveStatus === 'error' && !draft.conflict && (
        <div className={styles.errorBanner} role="alert">
          <span className={styles.errorText}>
            <WarningIcon size={14} aria-hidden="true" />
            <span>保存失败，已保留当前草稿。{draft.error}</span>
          </span>
          <Button
            variant="secondary"
            disabled={props.readOnly}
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
            readOnly={props.readOnly}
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
            readOnly={props.readOnly}
            mediaById={mediaById}
            slashState={slashState}
            slashItems={slashItems}
            fileInputRef={imageInputRef}
            onExecuteSlashCommand={executeSlashCommand}
            onUploadError={props.onError}
          />
        </DocumentErrorBoundary>
      </div>
    </>
  );
}
