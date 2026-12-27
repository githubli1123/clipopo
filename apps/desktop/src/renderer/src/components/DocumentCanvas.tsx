import { buildPlatformTimestampUrl, type MediaAsset, type VideoNoteStyle } from '@clipopo/shared';
import { Plus } from 'lucide-react';
import { useCallback, useMemo, useRef, useState, type JSX, type RefObject } from 'react';
import type { DesktopDocDto, DesktopSettingsDto } from '../../../shared/ipc.js';
import { extractHeadingsFromMarkdown, type MarkdownHeading } from '../markdown-codec/index.js';
import { DocumentPropertiesCard } from './DocumentPropertiesCard.js';
import { DocumentErrorBoundary } from './DocumentErrorBoundary.js';
import { EditorPanel } from './editor/EditorPanel.js';
import { MarkdownReader } from './reader/MarkdownReader.js';
import { domainLabelFromUrl } from '../utils/markdown.js';

export interface DocumentCanvasProps {
  readonly doc: DesktopDocDto | null;
  readonly settings: DesktopSettingsDto | null;
  readonly wideMode: boolean;
  readonly showMiniToc?: boolean;
  readonly editMode: boolean;
  readonly onAutoSave: (docId: string, title: string, contentMd: string) => Promise<boolean>;
  readonly onExitEdit: () => void;
  readonly onUpdateTags: (tags: string[]) => void;
  readonly onOpenCapture: () => void;
  readonly onArchiveMedia?: (docId: string, mediaId: string) => void;
  readonly onReleaseMedia?: (docId: string, mediaId: string) => void;
  readonly onAttachLocalMedia?: (docId: string, mediaId: string) => void;
  readonly onRegenerateNote?: (docId: string, noteStyle: VideoNoteStyle) => void;
  readonly onError?: (message: string) => void;
  readonly flushRef?: RefObject<(() => Promise<boolean>) | null>;
}

const EMPTY_MEDIA: readonly MediaAsset[] = [];

function scrollToHeading(id: string): void {
  const el = document.getElementById(id);
  if (el) {
    el.scrollIntoView({ block: 'start' });
  }
}

/**
 * 文档画布：阅读态渲染轻量 MarkdownReader（零 Tiptap 开销，不触碰 contentMd），
 * 编辑态按需挂载 Tiptap EditorPanel。读写共享媒体/公式/Mermaid 组件与 prose 样式。
 */
export function DocumentCanvas(props: DocumentCanvasProps): JSX.Element {
  const {
    doc,
    settings,
    wideMode,
    editMode,
    onAutoSave,
    onExitEdit,
    onUpdateTags,
    onOpenCapture,
    onArchiveMedia,
    onReleaseMedia,
    onAttachLocalMedia,
    onRegenerateNote,
    onError,
    flushRef,
  } = props;

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [sourceView, setSourceView] = useState(false);
  const [editHeadings, setEditHeadings] = useState<readonly MarkdownHeading[]>([]);

  const mediaById = useMemo(
    () => new Map((doc?.mediaManifest ?? EMPTY_MEDIA).map((item) => [item.id, item])),
    [doc?.mediaManifest],
  );

  const readHeadings = useMemo(
    () => (editMode || !doc ? [] : extractHeadingsFromMarkdown(doc.contentMd)),
    [doc, editMode],
  );
  const headings = editMode ? editHeadings : readHeadings;

  const handleEditHeadingsChange = useCallback((next: readonly MarkdownHeading[]) => {
    setEditHeadings(next);
  }, []);

  const handleSeekTimestamp = useCallback(
    (seconds: number) => {
      const videoEl = canvasRef.current?.querySelector<HTMLVideoElement>(
        'video.prose-media-video[controls]',
      );
      if (videoEl) {
        videoEl.currentTime = seconds;
        void videoEl.play().catch(() => undefined);
        videoEl.scrollIntoView({ block: 'center' });
        return;
      }
      const fallbackUrl =
        doc?.sourceUrl ??
        doc?.mediaManifest?.find(
          (m) => (m.kind === 'video' || m.kind === 'embed') && /^https?:\/\//i.test(m.sourceUrl),
        )?.sourceUrl;
      if (!fallbackUrl) return;
      const targetUrl = buildPlatformTimestampUrl(fallbackUrl, seconds);
      if (targetUrl) {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      }
    },
    [doc],
  );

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
    <div ref={canvasRef} className="canvas-scroll">
      {props.showMiniToc !== false && headings.length > 0 && (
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

        {editMode ? null : (
          <h1
            style={{
              fontSize: 'var(--font-title)',
              fontWeight: 600,
              lineHeight: 1.35,
              margin: '4px 0 0',
            }}
          >
            {doc.title}
          </h1>
        )}

        <DocumentPropertiesCard
          doc={doc}
          settings={settings}
          onUpdateTags={onUpdateTags}
          onRegenerateNote={
            onRegenerateNote ? (style) => onRegenerateNote(doc.id, style) : undefined
          }
        />

        {editMode ? (
          <EditorPanel
            key={doc.id}
            doc={doc}
            mediaById={mediaById}
            sourceView={sourceView}
            onToggleSourceView={() => setSourceView((prev) => !prev)}
            onAutoSave={onAutoSave}
            onExitEdit={onExitEdit}
            onError={onError}
            flushRef={flushRef}
            onHeadingsChange={handleEditHeadingsChange}
          />
        ) : (
          <DocumentErrorBoundary contentMd={doc.contentMd}>
            <MarkdownReader
              markdown={doc.contentMd}
              mediaById={mediaById}
              onSeekTimestamp={handleSeekTimestamp}
              onArchiveMedia={
                onArchiveMedia ? (mediaId) => onArchiveMedia(doc.id, mediaId) : undefined
              }
              onReleaseMedia={
                onReleaseMedia ? (mediaId) => onReleaseMedia(doc.id, mediaId) : undefined
              }
              onAttachLocalMedia={
                onAttachLocalMedia ? (mediaId) => onAttachLocalMedia(doc.id, mediaId) : undefined
              }
            />
          </DocumentErrorBoundary>
        )}
      </div>
    </div>
  );
}
