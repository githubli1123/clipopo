import type { MediaAsset } from '@clipopo/shared';
import { AlertTriangle, Plus } from 'lucide-react';
import { isValidElement, memo, useMemo, useState, type JSX, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { DesktopDocDto, DesktopSettingsDto } from '../../../shared/ipc.js';
import {
  domainLabelFromUrl,
  extractMarkdownHeadings,
  transformMarkdownUrl,
  type MarkdownHeading,
} from '../utils/markdown.js';
import { DocumentPropertiesCard } from './DocumentPropertiesCard.js';
import { MarkdownMedia } from './MarkdownMedia.js';

interface DocumentCanvasProps {
  readonly doc: DesktopDocDto | null;
  readonly settings: DesktopSettingsDto | null;
  readonly wideMode: boolean;
  readonly editMode: boolean;
  readonly onSaveEdit: (title: string, contentMd: string) => void;
  readonly onCancelEdit: () => void;
  readonly onUpdateTags: (tags: string[]) => void;
  readonly onOpenCapture: () => void;
}

function nodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(nodeText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return nodeText(node.props.children);
  }
  return '';
}

function scrollToHeading(id: string): void {
  const el = document.getElementById(id);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function findHeadingId(
  headings: readonly MarkdownHeading[],
  level: number,
  children: ReactNode,
): string | undefined {
  const text = nodeText(children).trim();
  return headings.find((h) => h.level === level && h.text === text)?.id;
}

const EMPTY_MEDIA: readonly MediaAsset[] = [];

const ArticleMarkdownBody = memo(function ArticleMarkdownBody({
  contentMd,
  headings,
  mediaManifest,
}: {
  readonly contentMd: string;
  readonly headings: readonly MarkdownHeading[];
  readonly mediaManifest: readonly MediaAsset[];
}): JSX.Element {
  const mediaById = useMemo(
    () => new Map(mediaManifest.map((item) => [item.id, item])),
    [mediaManifest],
  );

  const components = useMemo<Components>(
    () => ({
      img: ({ src, alt }) => <MarkdownMedia src={src} alt={alt} mediaById={mediaById} />,
      h1: ({ children }) => <h1 id={findHeadingId(headings, 1, children)}>{children}</h1>,
      h2: ({ children }) => <h2 id={findHeadingId(headings, 2, children)}>{children}</h2>,
      h3: ({ children }) => <h3 id={findHeadingId(headings, 3, children)}>{children}</h3>,
    }),
    [headings, mediaById],
  );

  return (
    <article className="prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={transformMarkdownUrl}
        components={components}
      >
        {contentMd}
      </ReactMarkdown>
    </article>
  );
});

export function DocumentCanvas(props: DocumentCanvasProps): JSX.Element {
  const {
    doc,
    settings,
    wideMode,
    editMode,
    onSaveEdit,
    onCancelEdit,
    onUpdateTags,
    onOpenCapture,
  } = props;

  const [draftTitle, setDraftTitle] = useState(doc?.title ?? '');
  const [draftContent, setDraftContent] = useState(doc?.contentMd ?? '');
  const contentMd = doc?.contentMd ?? '';
  const headings = useMemo(() => extractMarkdownHeadings(contentMd), [contentMd]);

  if (!doc) {
    return (
      <div className="canvas-scroll">
        <div
          className="canvas-inner"
          style={{ paddingTop: 96, textAlign: 'center', color: 'var(--muted)' }}
        >
          <h2 style={{ fontSize: 18, color: 'var(--text)', marginBottom: 8 }}>还没有剪藏或笔记</h2>
          <p style={{ fontSize: 13, marginBottom: 18 }}>
            点击左上角「采集 / 新建」，体验两阶段 DOM 清洗与跨设备 CAS 同步。
          </p>
          <button type="button" className="primary-btn" onClick={onOpenCapture}>
            <Plus size={14} />
            <span>开始第一篇采集</span>
          </button>
        </div>
      </div>
    );
  }

  const domain = domainLabelFromUrl(doc.sourceUrl, doc.kind);

  return (
    <div className="canvas-scroll">
      {!editMode && headings.length > 0 && (
        <div className="mini-toc">
          <div className="mini-toc-dashes">
            {headings.map((h) => (
              <div key={h.id} className="mini-toc-dash" style={{ width: h.level <= 2 ? 14 : 8 }} />
            ))}
          </div>
          <div className="mini-toc-popover">
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 6 }}>
              文档目录
            </div>
            {headings.map((h) => (
              <button
                key={h.id}
                type="button"
                className="menu-item"
                style={{ paddingLeft: h.level === 3 ? 18 : 8 }}
                onClick={() => scrollToHeading(h.id)}
              >
                <span
                  style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {h.text}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={`canvas-inner ${wideMode ? 'wide' : ''}`}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <span className="domain-badge">{domain.badge}</span>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
            {domain.label}
            {doc.author ? ` · ${doc.author}` : ''}
          </span>
        </div>

        {editMode ? (
          <input
            type="text"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            style={{
              width: '100%',
              fontSize: 28,
              fontWeight: 700,
              border: 'none',
              borderBottom: '1px solid var(--border)',
              background: 'transparent',
              padding: '4px 0',
              outline: 'none',
            }}
          />
        ) : (
          <h1 style={{ fontSize: 28, fontWeight: 700, lineHeight: 1.28, margin: '4px 0 0' }}>
            {doc.title}
          </h1>
        )}

        <DocumentPropertiesCard doc={doc} settings={settings} onUpdateTags={onUpdateTags} />

        {doc.syncStatus === 'conflict' && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '10px 14px',
              borderRadius: 10,
              border: '1px solid var(--danger)',
              background: 'rgba(220, 38, 38, 0.08)',
              marginBottom: 20,
              fontSize: 12,
            }}
          >
            <AlertTriangle size={15} color="var(--danger)" />
            <span>
              这是一份多端同步冲突保留副本（已标记为 local_only），请人工比对后决定保留或删除。
            </span>
          </div>
        )}

        {editMode ? (
          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: 10,
              overflow: 'hidden',
              background: 'var(--surface)',
            }}
          >
            <div
              style={{
                padding: '8px 12px',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 12,
                color: 'var(--muted)',
              }}
            >
              <span>Markdown 源码编辑（支持 blob:// 图片引用）</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="pill-btn" onClick={onCancelEdit}>
                  取消
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => onSaveEdit(draftTitle.trim() || doc.title, draftContent)}
                >
                  保存
                </button>
              </div>
            </div>
            <textarea
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              rows={20}
              style={{
                width: '100%',
                border: 'none',
                padding: 16,
                background: 'transparent',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                fontSize: 13,
                lineHeight: 1.65,
                outline: 'none',
                resize: 'vertical',
              }}
            />
          </div>
        ) : (
          <ArticleMarkdownBody
            contentMd={doc.contentMd}
            headings={headings}
            mediaManifest={doc.mediaManifest ?? EMPTY_MEDIA}
          />
        )}
      </div>
    </div>
  );
}
