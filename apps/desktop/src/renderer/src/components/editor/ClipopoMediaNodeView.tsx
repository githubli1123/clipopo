import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { X } from 'lucide-react';
import type { JSX } from 'react';
import { MarkdownMedia } from '../MarkdownMedia.js';
import { useEditorMediaMap } from './editor-media-context.js';

export function ClipopoMediaNodeView(props: ReactNodeViewProps): JSX.Element {
  const { node, editor, selected, deleteNode } = props;
  const mediaById = useEditorMediaMap();
  const src = typeof node.attrs['src'] === 'string' ? node.attrs['src'] : undefined;
  const alt = typeof node.attrs['alt'] === 'string' ? node.attrs['alt'] : undefined;
  const isEditable = editor.isEditable;

  return (
    <NodeViewWrapper
      as="span"
      className={`prose-media-node ${selected ? 'is-selected' : ''} ${isEditable ? 'is-editable' : ''}`}
      data-drag-handle={isEditable ? '' : undefined}
    >
      <MarkdownMedia src={src} alt={alt} mediaById={mediaById} />
      {isEditable && (
        <button
          type="button"
          className="prose-media-delete-btn"
          title="移除此媒体"
          aria-label="移除此媒体"
          contentEditable={false}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            deleteNode();
          }}
        >
          <X size={12} />
        </button>
      )}
    </NodeViewWrapper>
  );
}
