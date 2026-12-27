import { buildPlatformTimestampUrl, type MediaAsset, type VideoNoteStyle } from '@clipopo/shared';
import { Plus } from 'lucide-react';
import { useCallback, useMemo, useRef, useState, type JSX, type RefObject } from 'react';
import type { DesktopDocDto, DesktopSettingsDto } from '../../../shared/ipc.js';
import { useReadingContinuity, useSyncedActiveHeading } from '../hooks/useReadingContinuity.js';
import { extractHeadingsFromMarkdown, type MarkdownHeading } from '../markdown-codec/index.js';
import { DocumentErrorBoundary } from './DocumentErrorBoundary.js';
import { DocumentPropertiesCard } from './DocumentPropertiesCard.js';
import { EditorPanel } from './editor/EditorPanel.js';
import { MiniToc } from './MiniToc.js';
import { MarkdownReader } from './reader/MarkdownReader.js';
import { Button } from './ui/index.js';
import styles from './DocumentCanvas.module.css';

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
  readonly onActiveHeadingChange?: (headingId: string | null) => void;
  readonly flushRef?: RefObject<(() => Promise<boolean>) | null>;
}

const EMPTY_MEDIA: readonly MediaAsset[] = [];

function scrollToHeading(id: string): void {
  document.getElementById(id)?.scrollIntoView({ block: 'start' });
}

export function DocumentCanvas(props: DocumentCanvasProps): JSX.Element {
  const {
    doc,
    settings,
    wideMode,
    showMiniToc = true,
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
    onActiveHeadingChange,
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

  const { activeHeadingId } = useReadingContinuity({
    containerRef: canvasRef,
    docId: doc?.id ?? null,
    headings,
    editMode,
    sourceView,
    wideMode,
  });
  useSyncedActiveHeading(activeHeadingId, onActiveHeadingChange);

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
        <div className={`canvas-inner ${styles.empty}`}>
          <h2 className={styles.emptyTitle}>还没有剪藏或笔记</h2>
          <p className={styles.emptyDesc}>保存网页、导入视频，或写下第一篇笔记。</p>
          <Button variant="primary" icon={Plus} onClick={onOpenCapture}>
            开始第一篇采集
          </Button>
        </div>
      </div>
    );
  }

  const metaSlot = (
    <DocumentPropertiesCard
      doc={doc}
      settings={settings}
      onUpdateTags={onUpdateTags}
      onRegenerateNote={onRegenerateNote ? (style) => onRegenerateNote(doc.id, style) : undefined}
    />
  );

  return (
    <div ref={canvasRef} className="canvas-scroll">
      {showMiniToc && headings.length > 0 && (
        <MiniToc
          headings={headings}
          activeHeadingId={activeHeadingId}
          onSelectHeading={scrollToHeading}
        />
      )}

      <div className={`canvas-inner ${wideMode ? 'wide' : ''}`}>
        {editMode ? (
          <EditorPanel
            key={doc.id}
            doc={doc}
            mediaById={mediaById}
            metaSlot={metaSlot}
            sourceView={sourceView}
            onToggleSourceView={() => setSourceView((prev) => !prev)}
            onAutoSave={onAutoSave}
            onExitEdit={onExitEdit}
            onError={onError}
            flushRef={flushRef}
            onHeadingsChange={handleEditHeadingsChange}
          />
        ) : (
          <>
            <h1 className={styles.title}>{doc.title}</h1>
            {metaSlot}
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
          </>
        )}
      </div>
    </div>
  );
}
