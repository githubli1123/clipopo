import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import {
  BookmarkIcon,
  CheckCircleIcon,
  FireIcon,
  InfoIcon,
  LightbulbIcon,
  QuestionIcon,
  QuotesIcon,
  SparkleIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import type { JSX } from 'react';
import {
  CALLOUT_META,
  CALLOUT_TYPES,
  normalizeCalloutType,
  type CalloutType,
} from './callout-node.js';

export function renderCalloutIcon(type: CalloutType): JSX.Element {
  switch (type) {
    case 'tip':
      return <LightbulbIcon size={16} />;
    case 'success':
      return <CheckCircleIcon size={16} />;
    case 'important':
      return <SparkleIcon size={16} />;
    case 'warning':
    case 'caution':
      return <WarningIcon size={16} />;
    case 'danger':
      return <FireIcon size={16} />;
    case 'question':
      return <QuestionIcon size={16} />;
    case 'quote':
      return <QuotesIcon size={16} />;
    case 'example':
    case 'abstract':
      return <BookmarkIcon size={16} />;
    case 'note':
    case 'info':
      return <InfoIcon size={16} />;
  }
}

export function CalloutNodeView(props: ReactNodeViewProps): JSX.Element {
  const { node, editor, updateAttributes } = props;
  const calloutType = normalizeCalloutType(node.attrs['calloutType']);
  const rawTitle = typeof node.attrs['title'] === 'string' ? node.attrs['title'] : '';
  const meta = CALLOUT_META[calloutType];
  const isEditable = editor.isEditable;

  return (
    <NodeViewWrapper
      as="div"
      className={`prose-callout prose-callout--${meta.tone}`}
      data-callout-type={calloutType}
    >
      <div className="prose-callout-header" contentEditable={false}>
        <span className="prose-callout-icon">{renderCalloutIcon(calloutType)}</span>
        {isEditable ? (
          <div className="prose-callout-controls">
            <select
              className="prose-callout-select"
              value={calloutType}
              onChange={(e) =>
                updateAttributes({ calloutType: normalizeCalloutType(e.target.value) })
              }
            >
              {CALLOUT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {CALLOUT_META[t].label}
                </option>
              ))}
            </select>
            <input
              type="text"
              className="prose-callout-title-input"
              value={rawTitle}
              placeholder={meta.label}
              onChange={(e) => updateAttributes({ title: e.target.value || null })}
            />
          </div>
        ) : (
          <span className="prose-callout-title">{rawTitle.trim() || meta.label}</span>
        )}
      </div>
      <NodeViewContent className="prose-callout-body" />
    </NodeViewWrapper>
  );
}
