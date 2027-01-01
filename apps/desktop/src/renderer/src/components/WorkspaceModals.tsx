import { classifyClipUrl } from '@clipopo/shared';
import type { JSX, RefObject } from 'react';
import type { Appearance } from '../appearance/preferences.js';
import type { useClipopoApp } from '../hooks/useClipopoApp.js';
import type { useClipQueue } from '../hooks/useClipQueue.js';
import type { ReparseActionsState } from '../hooks/useReparseActions.js';
import type { useVideoQueue } from '../hooks/useVideoQueue.js';
import { CaptureModal } from './CaptureModal.js';
import type { ResolveDuplicate } from './DuplicateBookmarkDialog.js';
import { QuickSearchModal } from './QuickSearchModal.js';
import { ReparseModal } from './ReparseModal.js';
import { SettingsPage, type SettingsSectionId } from './settings/SettingsPage.js';

interface WorkspaceModalsProps {
  readonly app: ReturnType<typeof useClipopoApp>;
  readonly clipQueue: ReturnType<typeof useClipQueue>;
  readonly videoQueue: ReturnType<typeof useVideoQueue>;
  readonly reparse: ReparseActionsState;
  readonly preferences: Appearance;
  readonly editMode: boolean;
  readonly flushEditRef: RefObject<(() => Promise<boolean>) | null>;
  readonly searchOpen: boolean;
  readonly captureOpen: boolean;
  readonly settingsSection: SettingsSectionId | null;
  readonly onUpdateAppearance: (patch: Partial<Appearance>) => void;
  readonly onCloseSearch: () => void;
  readonly onCloseCapture: () => void;
  readonly onCloseSettings: () => void;
  readonly onSelectDoc: (id: string) => Promise<boolean>;
  readonly onExitEdit: () => void;
  readonly onEnterEdit: () => void;
}

export function WorkspaceModals(props: WorkspaceModalsProps): JSX.Element {
  const {
    app,
    clipQueue,
    videoQueue,
    reparse,
    preferences,
    editMode,
    flushEditRef,
    searchOpen,
    captureOpen,
    settingsSection,
    onUpdateAppearance,
    onCloseSearch,
    onCloseCapture,
    onCloseSettings,
    onSelectDoc,
    onEnterEdit,
  } = props;

  const toast = app.toastMessage && (
    <div role="status" className="toast-banner" onClick={app.dismissToast}>
      <span className="status-dot toast-dot" />
      <span>{app.toastMessage}</span>
    </div>
  );

  function closeSettings() {
    onCloseSettings();
    // Zooming can unmount the sidebar button that opened the dialog.
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const target =
        document.querySelector<HTMLButtonElement>('button[data-settings-trigger]') ??
        document.querySelector<HTMLButtonElement>('button[data-panel="left"]');
      target?.focus({ preventScroll: true });
    });
  }

  async function canChangeAccount() {
    if (!editMode) return true;
    if (!(await flushEditRef.current?.())) {
      closeSettings();
      app.showToast('草稿还没保存，请处理后再切换账号。');
      return false;
    }
    props.onExitEdit();
    return true;
  }

  const resolveDuplicate: ResolveDuplicate = async ({ url, docId }, choice) => {
    if (choice === 'open') {
      if (!(await onSelectDoc(docId)))
        throw new Error('当前草稿尚未保存。请先保存后再打开已有文档。');
      await app.refreshAll();
      return;
    }
    if (classifyClipUrl(url).kind === 'video') {
      if (!(await reparse.submitClipReparse({ docId, mode: 'full', targetMode: choice })))
        throw new Error('未能提交视频重新解析，请重试。');
      return;
    }
    if (choice === 'overwrite' && editMode && app.activeDoc?.id === docId) {
      if (!(await flushEditRef.current?.()))
        throw new Error('当前草稿尚未保存，请先保存后再重新抓取。');
      props.onExitEdit();
    }
    const result = await clipQueue.enqueueClips({
      urls: [url],
      ...(choice === 'overwrite' ? { overwriteDocId: docId } : { saveAsNew: true }),
    });
    if (result.failed?.length) throw new Error(result.failed[0]?.error);
    if (result.duplicates.length) throw new Error('收藏记录已更改，请重新提交链接。');
  };

  const activeTaskCount =
    clipQueue.tasks.filter((t) => t.status === 'running' || t.status === 'queued').length +
    videoQueue.jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;

  return (
    <>
      {searchOpen && (
        <QuickSearchModal
          docs={app.docs}
          onClose={onCloseSearch}
          onSelectDoc={(id) => void onSelectDoc(id)}
        />
      )}
      {captureOpen && (
        <CaptureModal
          toast={toast}
          readOnly={app.readOnly}
          activeTaskCount={activeTaskCount}
          onClose={onCloseCapture}
          onEnqueueClips={(urls) => clipQueue.enqueueClips({ urls })}
          onResolveDuplicate={resolveDuplicate}
          onEnqueueVideoUrls={videoQueue.enqueueVideoUrls}
          onPickAndImportLocalVideos={videoQueue.pickAndImportLocalVideos}
          onCreateNote={async (input) => {
            if (editMode && flushEditRef.current && !(await flushEditRef.current())) {
              app.showToast('当前文档保存失败，请先重试保存。');
              return false;
            }
            const ok = await app.createNote(input);
            if (ok) {
              clipQueue.setActiveTaskId(null);
              videoQueue.setActiveJobId(null);
              onEnterEdit();
            }
            return ok;
          }}
        />
      )}
      {settingsSection && (
        <SettingsPage
          toast={toast}
          initialSection={settingsSection}
          appearance={preferences}
          onAppearanceChange={onUpdateAppearance}
          authState={app.authState}
          settings={app.settings}
          authProfiles={app.authProfiles}
          onClose={closeSettings}
          readOnly={app.readOnly}
          onRegister={async (input) => (await canChangeAccount()) && app.register(input)}
          onLogin={async (input) => (await canChangeAccount()) && app.login(input)}
          onLoginWithProfile={async (input) =>
            (await canChangeAccount()) && app.loginWithProfile(input)
          }
          onDeleteAuthProfile={app.deleteAuthProfile}
          onLogout={async () => {
            if (await canChangeAccount()) await app.logout();
          }}
          onSyncNow={app.syncNow}
          onSetMirrorConfig={app.setMirrorConfig}
          onPickMirrorDir={app.pickMirrorDir}
          onMirrorAll={app.mirrorAll}
          onCleanupOrphanBlobs={app.cleanupOrphanBlobs}
          onDocumentsChanged={() => {
            void app.refreshAll();
          }}
        />
      )}
      {reparse.modalTarget && (
        <ReparseModal
          key={reparse.modalTarget.doc.id}
          doc={reparse.modalTarget.doc}
          trace={reparse.modalTarget.trace}
          initialArticleMode={reparse.modalTarget.articleMode}
          initialVideoMode={reparse.modalTarget.videoMode}
          onClose={reparse.closeModal}
          onOpenBrowser={reparse.openSourceBrowser}
          onSubmitClip={reparse.submitClipReparse}
          onSubmitVideo={reparse.submitVideoReparse}
        />
      )}
      {!settingsSection && !captureOpen && !searchOpen && !reparse.modalTarget && toast}
    </>
  );
}
