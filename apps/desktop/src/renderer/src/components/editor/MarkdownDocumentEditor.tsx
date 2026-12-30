import type { MediaAsset } from '@clipopo/shared';
import { EditorContent, type Editor } from '@tiptap/react';
import type { JSX, RefObject } from 'react';
import { ALLOWED_INGEST_IMAGE_MIMES } from '../../../../shared/ipc.js';
import { EditorBubbleMenu } from './EditorBubbleMenu.js';
import { EditorSlashMenu, type SlashCommandItem, type SlashMenuState } from './EditorSlashMenu.js';
import { TableControlsBar } from './TableControlsBar.js';
import { EditorMediaContext } from './editor-media-context.js';
import { insertUploadedImages } from './image-upload.js';

interface MarkdownDocumentEditorProps {
  readonly readOnly: boolean;
  readonly editor: Editor | null;
  readonly mediaById: ReadonlyMap<string, MediaAsset>;
  readonly slashState: SlashMenuState;
  readonly slashItems: readonly SlashCommandItem[];
  readonly fileInputRef: RefObject<HTMLInputElement | null>;
  readonly onExecuteSlashCommand: (item: SlashCommandItem) => void;
  readonly onUploadError?: (message: string) => void;
}

export function MarkdownDocumentEditor(props: MarkdownDocumentEditorProps): JSX.Element | null {
  const {
    editor,
    mediaById,
    slashState,
    slashItems,
    fileInputRef,
    onExecuteSlashCommand,
    onUploadError,
  } = props;

  if (!editor) {
    return null;
  }

  return (
    <EditorMediaContext.Provider value={mediaById}>
      <div className="prose prose-editor-host">
        {!props.readOnly && <EditorBubbleMenu editor={editor} />}
        {!props.readOnly && <TableControlsBar editor={editor} />}
        <EditorContent editor={editor} />
        {!props.readOnly && (
          <EditorSlashMenu state={slashState} items={slashItems} onSelect={onExecuteSlashCommand} />
        )}
        <input
          ref={fileInputRef}
          type="file"
          accept={ALLOWED_INGEST_IMAGE_MIMES.join(',')}
          multiple
          hidden
          onChange={(e) => {
            const fileList = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (fileList.length > 0) {
              void insertUploadedImages(editor, fileList, onUploadError);
            }
          }}
        />
      </div>
    </EditorMediaContext.Provider>
  );
}
