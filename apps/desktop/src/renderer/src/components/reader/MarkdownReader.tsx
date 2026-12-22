import { parseVideoTimestampHash, type MediaAsset } from '@clipopo/shared';
import { memo, type JSX, type ReactNode } from 'react';
import { markdownToDocJson, type DocNode } from '../../markdown-codec/index.js';
import { MarkdownMedia } from '../MarkdownMedia.js';
import { renderCalloutIcon } from '../editor/CalloutNodeView.js';
import { CALLOUT_META, normalizeCalloutType } from '../editor/callout-node.js';
import { renderKatexHtml } from '../editor/MathNodeView.js';
import { ReaderCodeBlock } from './ReaderCodeBlock.js';
import { groupDetailsBlocks } from './reader-details.js';

interface MarkdownReaderProps {
  readonly markdown: string;
  readonly mediaById: ReadonlyMap<string, MediaAsset>;
  readonly onSeekTimestamp?: (seconds: number) => void;
  readonly onArchiveMedia?: (mediaId: string) => void;
  readonly onReleaseMedia?: (mediaId: string) => void;
  readonly onAttachLocalMedia?: (mediaId: string) => void;
}

interface ReaderContext {
  readonly mediaById: ReadonlyMap<string, MediaAsset>;
  readonly onSeekTimestamp?: (seconds: number) => void;
  readonly onArchiveMedia?: (mediaId: string) => void;
  readonly onReleaseMedia?: (mediaId: string) => void;
  readonly onAttachLocalMedia?: (mediaId: string) => void;
  headingIndex: number;
}

/**
 * 只读 Markdown 阅读器：直接消费 markdown-codec 产出的 ProseMirror 文档 JSON，
 * 与编辑态共享同一套媒体/公式/Mermaid 展示组件和 `.prose` 样式。
 * 阅读态零 Tiptap 实例、零 Schema 编译、零 NodeView 开销，且绝不触碰 `contentMd`。
 */
function renderTopLevelBlocks(nodes: readonly DocNode[], ctx: ReaderContext): ReactNode[] {
  return groupDetailsBlocks(nodes).map((entry) =>
    entry.kind === 'details' ? (
      <details key={entry.key} className="prose-details">
        <summary className="prose-details-summary">{entry.summary}</summary>
        <div className="prose-details-body">{renderTopLevelBlocks(entry.bodyNodes, ctx)}</div>
      </details>
    ) : (
      <RenderBlock key={entry.key} node={entry.node} ctx={ctx} />
    ),
  );
}

export const MarkdownReader = memo(function MarkdownReader(
  props: MarkdownReaderProps,
): JSX.Element {
  const doc = markdownToDocJson(props.markdown);
  const ctx: ReaderContext = {
    mediaById: props.mediaById,
    onSeekTimestamp: props.onSeekTimestamp,
    onArchiveMedia: props.onArchiveMedia,
    onReleaseMedia: props.onReleaseMedia,
    onAttachLocalMedia: props.onAttachLocalMedia,
    headingIndex: 0,
  };
  return (
    <div className="prose prose-editor-host">{renderTopLevelBlocks(doc.content ?? [], ctx)}</div>
  );
});

function RenderBlock(props: { node: DocNode; ctx: ReaderContext }): JSX.Element | null {
  const { node, ctx } = props;
  switch (node.type) {
    case 'heading': {
      const level = headingLevel(node);
      const id = level <= 3 ? `heading-${ctx.headingIndex++}` : undefined;
      const children = renderInline(node.content ?? [], ctx);
      const Tag = `h${level}` as 'h1';
      return <Tag id={id}>{children}</Tag>;
    }
    case 'paragraph':
      return <p>{renderInline(node.content ?? [], ctx)}</p>;
    case 'blockquote':
      return <blockquote>{renderBlocks(node.content ?? [], ctx)}</blockquote>;
    case 'callout':
      return <CalloutFrame node={node} ctx={ctx} />;
    case 'codeBlock':
      return (
        <ReaderCodeBlock
          language={typeof node.attrs?.['language'] === 'string' ? node.attrs['language'] : ''}
          code={blockText(node)}
        />
      );
    case 'mediaBlock':
      return <MediaBlock node={node} ctx={ctx} />;
    case 'bulletList':
      return (
        <ul>
          {(node.content ?? []).map((item, i) => (
            <li key={i}>{renderBlocks(item.content ?? [], ctx)}</li>
          ))}
        </ul>
      );
    case 'orderedList': {
      const start = Number(node.attrs?.['start'] ?? 1);
      return (
        <ol start={start > 1 ? start : undefined}>
          {(node.content ?? []).map((item, i) => (
            <li key={i}>{renderBlocks(item.content ?? [], ctx)}</li>
          ))}
        </ol>
      );
    }
    case 'taskList':
      return (
        <ul className="prose-task-list">
          {(node.content ?? []).map((item, i) => (
            <li key={i} className="prose-task-item">
              <input type="checkbox" checked={item.attrs?.['checked'] === true} readOnly />
              {renderBlocks(item.content ?? [], ctx)}
            </li>
          ))}
        </ul>
      );
    case 'table':
      return <TableFrame node={node} ctx={ctx} />;
    case 'horizontalRule':
      return <hr />;
    case 'blockMath':
      return (
        <div
          className="prose-math-render prose-math-block"
          dangerouslySetInnerHTML={{ __html: renderKatexHtml(attrStr(node, 'latex'), true) }}
        />
      );
    case 'rawMarkdownBlock':
      return <pre className="prose-raw-markdown-body">{attrStr(node, 'value')}</pre>;
    default:
      return null;
  }
}

function CalloutFrame(props: { node: DocNode; ctx: ReaderContext }): JSX.Element {
  const { node, ctx } = props;
  const calloutType = normalizeCalloutType(node.attrs?.['calloutType']);
  const meta = CALLOUT_META[calloutType];
  const rawTitle = attrStr(node, 'title').trim();
  return (
    <div className={`prose-callout prose-callout--${meta.tone}`} data-callout-type={calloutType}>
      <div className="prose-callout-header" contentEditable={false}>
        <span className="prose-callout-icon">{renderCalloutIcon(calloutType)}</span>
        <span className="prose-callout-title">{rawTitle || meta.label}</span>
      </div>
      <div className="prose-callout-body">{renderBlocks(node.content ?? [], ctx)}</div>
    </div>
  );
}

function MediaBlock(props: { node: DocNode; ctx: ReaderContext }): JSX.Element {
  const { node, ctx } = props;
  const src = attrStr(node, 'src');
  const alt = attrStr(node, 'alt');
  const attrHref = attrStr(node, 'href');
  const hrefMark = (node.marks ?? []).find((mark) => mark.type === 'link');
  const markHref = typeof hrefMark?.attrs?.['href'] === 'string' ? hrefMark.attrs['href'] : '';
  const href = attrHref || markHref || undefined;
  const media = (
    <MarkdownMedia
      src={src}
      alt={alt}
      mediaById={ctx.mediaById}
      onArchiveMedia={ctx.onArchiveMedia}
      onReleaseMedia={ctx.onReleaseMedia}
      onAttachLocalMedia={ctx.onAttachLocalMedia}
    />
  );
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer noopener" className="prose-media-block">
        {media}
      </a>
    );
  }
  return <div className="prose-media-block">{media}</div>;
}

function TableFrame(props: { node: DocNode; ctx: ReaderContext }): JSX.Element {
  const { node, ctx } = props;
  const rows = (node.content ?? []).filter((row) => row.type === 'tableRow');
  const [header, ...bodyRows] = rows;
  return (
    <table>
      {header && (
        <thead>
          <tr>
            {(header.content ?? []).map((cell, i) => (
              <th key={i}>{renderInline(firstParagraphInline(cell), ctx)}</th>
            ))}
          </tr>
        </thead>
      )}
      <tbody>
        {bodyRows.map((row, r) => (
          <tr key={r}>
            {(row.content ?? []).map((cell, i) => (
              <td key={i}>{renderInline(firstParagraphInline(cell), ctx)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function firstParagraphInline(cell: DocNode): readonly DocNode[] {
  const paragraph = (cell.content ?? []).find((block) => block.type === 'paragraph');
  return paragraph?.content ?? [];
}

function renderBlocks(nodes: readonly DocNode[], ctx: ReaderContext): ReactNode[] {
  return renderTopLevelBlocks(nodes, ctx);
}

function renderInline(nodes: readonly DocNode[], ctx: ReaderContext): ReactNode[] {
  return nodes.map((node, index) => <RenderInline key={index} node={node} ctx={ctx} />);
}

function RenderInline(props: { node: DocNode; ctx: ReaderContext }): ReactNode {
  const { node, ctx } = props;
  if (node.type === 'text') {
    return <span>{applyMarks(node.text ?? '', node.marks ?? [], ctx)}</span>;
  }
  if (node.type === 'inlineImage') {
    return (
      <MarkdownMedia
        src={attrStr(node, 'src') || undefined}
        alt={attrStr(node, 'alt') || undefined}
        mediaById={ctx.mediaById}
        onArchiveMedia={ctx.onArchiveMedia}
        onReleaseMedia={ctx.onReleaseMedia}
        onAttachLocalMedia={ctx.onAttachLocalMedia}
      />
    );
  }
  if (node.type === 'inlineMath') {
    return (
      <span
        className="prose-math-inline"
        dangerouslySetInnerHTML={{ __html: renderKatexHtml(attrStr(node, 'latex'), false) }}
      />
    );
  }
  if (node.type === 'hardBreak') {
    return <br />;
  }
  return null;
}

function applyMarks(
  text: string,
  marks: readonly { type: string; attrs?: Record<string, unknown> }[],
  ctx: ReaderContext,
): ReactNode {
  let current: ReactNode = text;
  for (const mark of marks) {
    switch (mark.type) {
      case 'bold':
        current = <strong>{current}</strong>;
        break;
      case 'italic':
        current = <em>{current}</em>;
        break;
      case 'strike':
        current = <del>{current}</del>;
        break;
      case 'code':
        current = <code>{current}</code>;
        break;
      case 'highlight':
        current = <mark>{current}</mark>;
        break;
      case 'subscript':
        current = <sub>{current}</sub>;
        break;
      case 'superscript':
        current = <sup>{current}</sup>;
        break;
      case 'link': {
        const href = typeof mark.attrs?.['href'] === 'string' ? mark.attrs['href'] : '';
        const timestampSec = parseVideoTimestampHash(href);
        if (timestampSec !== null) {
          current = (
            <a
              href={href}
              className="prose-timestamp-link"
              onClick={(e) => {
                e.preventDefault();
                ctx.onSeekTimestamp?.(timestampSec);
              }}
            >
              {current}
            </a>
          );
        } else {
          current = (
            <a href={href} target="_blank" rel="noreferrer noopener">
              {current}
            </a>
          );
        }
        break;
      }
      default:
        break;
    }
  }
  return current;
}

function headingLevel(node: DocNode): number {
  const level = Number(node.attrs?.['level'] ?? 1);
  return level >= 1 && level <= 6 ? level : 1;
}

function attrStr(node: DocNode, key: string): string {
  const value = node.attrs?.[key];
  return typeof value === 'string' ? value : '';
}

function blockText(node: DocNode): string {
  return (node.content ?? [])
    .map((child) => (child.type === 'text' ? (child.text ?? '') : ''))
    .join('');
}
