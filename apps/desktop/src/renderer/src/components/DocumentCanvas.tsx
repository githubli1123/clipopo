import { buildPlatformTimestampUrl, type MediaAsset } from '@clipopo/shared';
import { PlusIcon } from '@phosphor-icons/react';
import { useCallback, useMemo, useRef, useState, type JSX, type RefObject } from 'react';
import type {
  ArticleReparseMode,
  DesktopDocDto,
  DesktopSettingsDto,
  VideoReparseMode,
} from '../../../shared/ipc.js';
import type { SaveDraft } from '../hooks/clipopoAppActions.js';
import { useTargetDiagnosticTrace } from '../hooks/useDiagnostics.js';
import { useReadingContinuity, useSyncedActiveHeading } from '../hooks/useReadingContinuity.js';
import { extractHeadingsFromMarkdown, type MarkdownHeading } from '../markdown-codec/index.js';
import type { ActiveReparseStatus } from '../utils/reparse.js';
import { DocumentErrorBoundary } from './DocumentErrorBoundary.js';
import { DocumentPropertiesCard } from './DocumentPropertiesCard.js';
import { DocumentReparseBanner } from './DocumentReparseBanner.js';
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
  readonly activeReparse?: ActiveReparseStatus | null;
  readonly onAutoSave: SaveDraft;
  readonly readOnly?: boolean;
  readonly onExitEdit: () => void;
  readonly onUpdateTags: (tags: string[]) => void;
  readonly onOpenCapture: () => void;
  readonly onArchiveMedia?: (docId: string, mediaId: string) => void;
  readonly onReleaseMedia?: (docId: string, mediaId: string) => void;
  readonly onAttachLocalMedia?: (docId: string, mediaId: string) => void;
  readonly onOpenReparse?: (
    doc: DesktopDocDto,
    preset?: {
      readonly articleMode?: ArticleReparseMode;
      readonly videoMode?: VideoReparseMode;
    },
  ) => void;
  readonly onQuickRepairMedia?: (docId: string) => void;
  readonly onInspectReparse?: (status: ActiveReparseStatus) => void;
  readonly onCancelReparse?: (status: ActiveReparseStatus) => void;
  readonly onOpenBrowser?: (url: string) => void;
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
    activeReparse = null,
    onAutoSave,
    readOnly = false,
    onExitEdit,
    onUpdateTags,
    onOpenCapture,
    onArchiveMedia,
    onReleaseMedia,
    onAttachLocalMedia,
    onOpenReparse,
    onQuickRepairMedia,
    onInspectReparse,
    onCancelReparse,
    onOpenBrowser,
    onError,
    onActiveHeadingChange,
    flushRef,
  } = props;

  const isClipDoc = doc?.kind === 'article_clip' || doc?.kind === 'video_note';
  const { trace } = useTargetDiagnosticTrace({
    documentId: isClipDoc ? doc.id : null,
    enabled: Boolean(isClipDoc),
    refreshKey: doc?.updatedAt ?? null,
  });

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
      const cards = Array.from(
        canvasRef.current?.querySelectorAll<HTMLElement>('[data-timeline-media]') ?? [],
      );
      const card = cards[0];
      const id = card?.dataset.timelineMedia;
      if (!card || !id) return onError?.('正文里没有可定位的音视频。');
      if (cards.some((item) => item.dataset.timelineMedia !== id))
        return onError?.('正文里有多个音视频，无法确定这个时间点对应的媒体。');
      const player = card.querySelector<HTMLMediaElement>('video, audio');
      if (player) {
        player.currentTime = seconds;
        void player.play().catch(() => undefined);
        player.scrollIntoView({ block: 'center' });
        return;
      }
      const media = mediaById.get(id);
      const source =
        doc?.kind === 'video_note' ? (doc.sourceUrl ?? media?.sourceUrl) : media?.sourceUrl;
      const targetUrl = source && buildPlatformTimestampUrl(source, seconds);
      if (!targetUrl) return onError?.('当前媒体没有可打开的来源。');
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    },
    [doc, mediaById, onError],
  );

  if (!doc) {
    return (
      <div className="canvas-scroll">
        <div className={`canvas-inner ${styles.empty}`}>
          <h2 className={styles.emptyTitle}>还没有剪藏或笔记</h2>
          <p className={styles.emptyDesc}>保存网页、导入视频，或写下第一篇笔记。</p>
          <Button variant="primary" icon={PlusIcon} disabled={readOnly} onClick={onOpenCapture}>
            开始第一篇采集
          </Button>
        </div>
      </div>
    );
  }

  const metaSlot = (
    <DocumentPropertiesCard
      readOnly={readOnly}
      doc={doc}
      settings={settings}
      onUpdateTags={onUpdateTags}
    />
  );

  const reparseBanner = (
    <DocumentReparseBanner
      doc={doc}
      editMode={editMode}
      trace={trace}
      activeReparse={activeReparse}
      onInspectReparse={onInspectReparse}
      onCancelReparse={onCancelReparse}
      onOpenReparse={onOpenReparse}
      onQuickRepairMedia={onQuickRepairMedia}
      onOpenBrowser={onOpenBrowser}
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
          <>
            {reparseBanner}
            <EditorPanel
              key={doc.id}
              doc={doc}
              mediaById={mediaById}
              metaSlot={metaSlot}
              sourceView={sourceView}
              onToggleSourceView={() => setSourceView((prev) => !prev)}
              readOnly={readOnly}
              onAutoSave={onAutoSave}
              onExitEdit={onExitEdit}
              onError={onError}
              flushRef={flushRef}
              onHeadingsChange={handleEditHeadingsChange}
            />
          </>
        ) : (
          <>
            <h1 className={styles.title}>{doc.title}</h1>
            {metaSlot}
            {reparseBanner}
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
