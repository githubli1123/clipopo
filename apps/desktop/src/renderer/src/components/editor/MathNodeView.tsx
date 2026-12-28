import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import katex from 'katex';
import { CheckIcon, TrashIcon } from '@phosphor-icons/react';
import { useState, type JSX } from 'react';

export function renderKatexHtml(latex: string, displayMode: boolean): string {
  const trimmed = latex.trim();
  if (!trimmed) {
    return '';
  }
  return katex.renderToString(trimmed, {
    displayMode,
    throwOnError: false,
    strict: 'ignore',
  });
}

export function MathNodeView(props: ReactNodeViewProps): JSX.Element {
  const { node, editor, selected, updateAttributes, deleteNode } = props;
  const isBlock = node.type.name === 'blockMath';
  const latex = typeof node.attrs['latex'] === 'string' ? node.attrs['latex'] : '';
  const isEditable = editor.isEditable;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(latex);

  const previewHtml = renderKatexHtml(editing ? draft : latex, isBlock);

  function openEditor(): void {
    if (!isEditable) {
      return;
    }
    setDraft(latex);
    setEditing(true);
  }

  function commitEdit(): void {
    const trimmed = draft.trim();
    if (!trimmed) {
      deleteNode();
      return;
    }
    updateAttributes({ latex: trimmed });
    setEditing(false);
  }

  function cancelEdit(): void {
    setDraft(latex);
    setEditing(false);
  }

  if (isBlock) {
    return (
      <NodeViewWrapper
        as="div"
        className={`prose-math-block ${selected ? 'is-selected' : ''} ${isEditable ? 'is-editable' : ''}`}
      >
        {editing && isEditable ? (
          <div className="prose-math-editor" contentEditable={false}>
            <div className="prose-math-editor-head">
              <span>LaTeX 块级公式</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="prose-table-btn" onClick={cancelEdit}>
                  取消
                </button>
                <button
                  type="button"
                  className="prose-table-btn is-danger"
                  onClick={() => deleteNode()}
                  title="删除公式"
                >
                  <TrashIcon size={14} />
                </button>
                <button
                  type="button"
                  className="prose-table-btn"
                  onClick={commitEdit}
                  title="保存 (Ctrl+Enter)"
                >
                  <CheckIcon size={14} />
                </button>
              </div>
            </div>
            <textarea
              className="prose-math-textarea"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  commitEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelEdit();
                }
              }}
              rows={3}
              autoFocus
            />
            {previewHtml && (
              <div
                className="prose-math-preview"
                dangerouslySetInnerHTML={{ __html: previewHtml }}
              />
            )}
          </div>
        ) : (
          <div
            className="prose-math-render"
            contentEditable={false}
            onClick={openEditor}
            title={isEditable ? '点击编辑 LaTeX 公式' : undefined}
          >
            {previewHtml ? (
              <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
            ) : (
              <span className="prose-math-empty">空公式块（点击编辑）</span>
            )}
          </div>
        )}
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="span"
      className={`prose-math-inline ${selected ? 'is-selected' : ''} ${isEditable ? 'is-editable' : ''}`}
    >
      {editing && isEditable ? (
        <span className="prose-math-inline-editor" contentEditable={false}>
          <input
            type="text"
            className="prose-math-inline-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitEdit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                cancelEdit();
              }
            }}
            autoFocus
          />
          <button
            type="button"
            className="prose-table-btn"
            onClick={commitEdit}
            title="确认 (Enter)"
          >
            <CheckIcon size={11} />
          </button>
          <button
            type="button"
            className="prose-table-btn is-danger"
            onClick={() => deleteNode()}
            title="删除公式"
          >
            <TrashIcon size={11} />
          </button>
        </span>
      ) : (
        <span
          className="prose-math-render"
          contentEditable={false}
          onClick={openEditor}
          title={isEditable ? '点击编辑行内公式' : undefined}
          dangerouslySetInnerHTML={{ __html: previewHtml || '<span>$...$</span>' }}
        />
      )}
    </NodeViewWrapper>
  );
}
