import { useEditorState, type Editor } from '@tiptap/react';
import type { JSX } from 'react';

interface TableControlsBarProps {
  readonly editor: Editor;
}

export function TableControlsBar({ editor }: TableControlsBarProps): JSX.Element | null {
  const inTable = useEditorState({
    editor,
    selector: (ctx) => ctx.editor.isEditable && ctx.editor.isActive('table'),
  });

  if (!inTable) {
    return null;
  }

  return (
    <div className="prose-table-controls" role="toolbar" aria-label="表格操作">
      <span className="prose-table-label">表格</span>
      <button
        type="button"
        className="prose-table-btn"
        onClick={() => editor.chain().focus().addRowAfter().run()}
      >
        + 行
      </button>
      <button
        type="button"
        className="prose-table-btn"
        onClick={() => editor.chain().focus().deleteRow().run()}
      >
        - 行
      </button>
      <button
        type="button"
        className="prose-table-btn"
        onClick={() => editor.chain().focus().addColumnAfter().run()}
      >
        + 列
      </button>
      <button
        type="button"
        className="prose-table-btn"
        onClick={() => editor.chain().focus().deleteColumn().run()}
      >
        - 列
      </button>
      <button
        type="button"
        className="prose-table-btn is-danger"
        onClick={() => editor.chain().focus().deleteTable().run()}
      >
        删表
      </button>
    </div>
  );
}
