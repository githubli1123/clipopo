import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { XIcon } from '@phosphor-icons/react';
import type { JSX } from 'react';
import { MarkdownMedia } from '../MarkdownMedia.js';
import { useEditorMediaMap } from './editor-media-context.js';

export function ClipopoMediaNodeView(props: ReactNodeViewProps): JSX.Element {
  const { node, editor, selected, deleteNode } = props;
  const mediaById = useEditorMediaMap();
  const src = typeof node.attrs['src'] === 'string' ? node.attrs['src'] : undefined;
  const alt = typeof node.attrs['alt'] === 'string' ? node.attrs['alt'] : undefined;
  const isEditable = editor.isEditable;
  const isBlock = node.type.name === 'mediaBlock';

  const hrefMark = node.marks.find((mark) => mark.type.name === 'link');
  const href = typeof hrefMark?.attrs['href'] === 'string' ? hrefMark.attrs['href'] : undefined;

  const media = <MarkdownMedia src={src} alt={alt} mediaById={mediaById} />;
  const wrapped = href ? (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="prose-media-link"
      contentEditable={false}
      onClick={(e) => e.preventDefault()}
    >
      {media}
    </a>
  ) : (
    media
  );

  return (
    <NodeViewWrapper
      as={isBlock ? 'div' : 'span'}
      className={`prose-media-node ${isBlock ? 'prose-media-block' : ''} ${
        selected ? 'is-selected' : ''
      } ${isEditable ? 'is-editable' : ''}`}
      data-drag-handle={isEditable ? '' : undefined}
    >
      {wrapped}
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
          <XIcon size={14} />
        </button>
      )}
    </NodeViewWrapper>
  );
}
