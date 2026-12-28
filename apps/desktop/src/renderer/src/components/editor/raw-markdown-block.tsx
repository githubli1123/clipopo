import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { FileCodeIcon } from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import { Node, mergeAttributes } from '@tiptap/react';

/**
 * 原文透传块：编辑器暂不建模的 Markdown 语法（YAML Frontmatter、HTML 块、
 * 脚注定义等）以原子节点原样保留，序列化时逐字输出，杜绝静默丢内容。
 */
const RawMarkdownBlockNode = Node.create({
  name: 'rawMarkdownBlock',
  group: 'block',
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      value: { default: '' },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'pre[data-clipopo-raw]',
        getAttrs: (el) => {
          if (!(el instanceof HTMLElement)) return false;
          return { value: el.textContent ?? '' };
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'pre',
      mergeAttributes(HTMLAttributes, { 'data-clipopo-raw': 'markdown' }),
      String(node.attrs['value'] ?? ''),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(RawMarkdownBlockView);
  },
});

export { RawMarkdownBlockNode };

function RawMarkdownBlockView(props: NodeViewProps): JSX.Element {
  const { node, selected, editor, updateAttributes } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const value = typeof node.attrs['value'] === 'string' ? node.attrs['value'] : '';
  const isEditable = editor.isEditable;

  return (
    <NodeViewWrapper
      as="div"
      className={`prose-raw-markdown ${selected ? 'is-selected' : ''}`}
      data-drag-handle={isEditable ? '' : undefined}
    >
      <div className="prose-raw-markdown-header" contentEditable={false}>
        <FileCodeIcon size={14} />
        <span>原文透传块（Frontmatter / HTML / 脚注，原样保留）</span>
        {isEditable && (
          <button
            type="button"
            className="prose-table-btn"
            contentEditable={false}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={() => {
              setDraft(value);
              setEditing((prev) => !prev);
            }}
          >
            {editing ? '收起' : '编辑'}
          </button>
        )}
      </div>
      {editing && isEditable ? (
        <textarea
          className="prose-math-textarea"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              updateAttributes({ value: draft });
              setEditing(false);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setEditing(false);
            }
          }}
          rows={Math.min(12, Math.max(3, draft.split('\n').length))}
          contentEditable={false}
          autoFocus
        />
      ) : (
        <pre className="prose-raw-markdown-body" contentEditable={false}>
          {value}
        </pre>
      )}
    </NodeViewWrapper>
  );
}
