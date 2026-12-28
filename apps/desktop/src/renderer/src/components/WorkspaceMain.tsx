import type { JSX, RefObject } from 'react';
import type { Appearance } from '../appearance/preferences.js';
import type { useClipopoApp } from '../hooks/useClipopoApp.js';
import type { useClipQueue } from '../hooks/useClipQueue.js';
import type { ReparseActionsState } from '../hooks/useReparseActions.js';
import type { useVideoQueue } from '../hooks/useVideoQueue.js';
import { ClipTaskView } from './ClipTaskView.js';
import { DocumentCanvas } from './DocumentCanvas.js';
import { VideoJobView } from './VideoJobView.js';

interface WorkspaceMainProps {
  readonly app: ReturnType<typeof useClipopoApp>;
  readonly clipQueue: ReturnType<typeof useClipQueue>;
  readonly videoQueue: ReturnType<typeof useVideoQueue>;
  readonly reparse: ReparseActionsState;
  readonly preferences: Appearance;
  readonly editMode: boolean;
  readonly flushEditRef: RefObject<(() => Promise<boolean>) | null>;
  readonly onExitEdit: () => void;
  readonly onOpenCapture: () => void;
  readonly onSelectDoc: (id: string) => void;
  readonly onCopyText: (text: string, label: string) => void;
  readonly onActiveHeadingChange: (headingId: string | null) => void;
}

export function WorkspaceMain(props: WorkspaceMainProps): JSX.Element {
  const {
    app,
    clipQueue,
    videoQueue,
    reparse,
    preferences,
    editMode,
    flushEditRef,
    onExitEdit,
    onOpenCapture,
    onSelectDoc,
    onCopyText,
    onActiveHeadingChange,
  } = props;

  if (app.loading) {
    return <div className="workspace-loading">加载工作区...</div>;
  }
  if (clipQueue.activeTask) {
    return (
      <ClipTaskView
        task={clipQueue.activeTask}
        onCancel={(id) => void clipQueue.cancelClipTask(id)}
        onRetry={(id) => void clipQueue.retryClipTask(id)}
        onDismiss={(id) => void clipQueue.dismissClipTask(id)}
        onCopyUrl={(url) => onCopyText(url, '链接')}
        onOpenDoc={onSelectDoc}
        onOpenBrowser={reparse.openSourceBrowser}
      />
    );
  }
  if (videoQueue.activeJob) {
    return (
      <VideoJobView
        job={videoQueue.activeJob}
        onCancel={(id) => void videoQueue.cancelVideoJob(id)}
        onRetry={(id) => void videoQueue.retryVideoJob(id)}
        onDismiss={(id) => void videoQueue.dismissVideoJob(id)}
        onCopySource={(text) => onCopyText(text, '来源信息')}
        onOpenDoc={onSelectDoc}
        onOpenBrowser={reparse.openSourceBrowser}
      />
    );
  }
  return (
    <DocumentCanvas
      showMiniToc={preferences.miniToc}
      key={app.activeDoc?.id ?? 'empty'}
      doc={app.activeDoc}
      settings={app.settings}
      wideMode={preferences.wide}
      editMode={editMode}
      activeReparse={reparse.activeDocReparse}
      onAutoSave={(docId, title, contentMd) =>
        app.updateDoc({ id: docId, title, contentMd }, { silent: true })
      }
      onExitEdit={onExitEdit}
      onUpdateTags={(tags) => {
        if (app.activeDoc) void app.updateDoc({ id: app.activeDoc.id, tags });
      }}
      onOpenCapture={onOpenCapture}
      onArchiveMedia={(docId, mediaId) => void videoQueue.archiveVideoMedia(docId, mediaId)}
      onReleaseMedia={(docId, mediaId) =>
        void videoQueue.releaseVideoMedia(docId, mediaId).then((updated) => {
          if (updated) void app.refreshAll();
        })
      }
      onAttachLocalMedia={(docId, mediaId) =>
        void videoQueue.attachLocalVideoMedia(docId, mediaId).then((updated) => {
          if (updated) void app.refreshAll();
        })
      }
      onOpenReparse={reparse.openReparseForDoc}
      onQuickRepairMedia={reparse.quickRepairArticleMedia}
      onInspectReparse={reparse.inspectActiveReparse}
      onCancelReparse={reparse.cancelActiveReparse}
      onOpenBrowser={reparse.openSourceBrowser}
      onError={app.showToast}
      onActiveHeadingChange={onActiveHeadingChange}
      flushRef={flushEditRef}
    />
  );
}
