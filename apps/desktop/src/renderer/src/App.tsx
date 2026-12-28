import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type JSX } from 'react';
import { appearance } from './appearance/bootstrap.js';
import type { Appearance } from './appearance/preferences.js';
import {
  INSPECTOR_DEFAULT,
  INSPECTOR_MAX,
  INSPECTOR_MIN,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
} from './appearance/workspace-layout.js';
import { ClipTaskView } from './components/ClipTaskView.js';
import { DocumentCanvas } from './components/DocumentCanvas.js';
import { HeaderBar } from './components/HeaderBar.js';
import { ResizeHandle } from './components/ResizeHandle.js';
import { RightOutlinePanel } from './components/RightOutlinePanel.js';
import type { SettingsSectionId } from './components/settings/SettingsPage.js';
import { Sidebar } from './components/Sidebar.js';
import { VideoJobView } from './components/VideoJobView.js';
import { WorkspaceModals } from './components/WorkspaceModals.js';
import { useAppUpdate } from './hooks/useAppUpdate.js';
import { useClipopoApp } from './hooks/useClipopoApp.js';
import { useClipQueue } from './hooks/useClipQueue.js';
import { useDocHistory } from './hooks/useDocHistory.js';
import { useGlobalErrorReporter } from './hooks/useGlobalErrorReporter.js';
import { useVideoQueue } from './hooks/useVideoQueue.js';
import { excerptFromMarkdown, useWorkspaceShortcuts } from './hooks/useWorkspaceEffects.js';
import { useWorkspaceLayout } from './hooks/useWorkspaceLayout.js';

export function App(): JSX.Element {
  useGlobalErrorReporter();
  const app = useClipopoApp();
  const appUpdate = useAppUpdate(app.showToast);
  const clipQueue = useClipQueue({
    hasActiveDoc: app.activeDoc !== null,
    onTaskCompleted: (docId, title, shouldSelect) => {
      if (shouldSelect) app.setActiveId(docId);
      void app.refreshAll();
      app.showToast(`剪藏完成：「${title}」`);
    },
    showToast: app.showToast,
  });
  const videoQueue = useVideoQueue({
    hasActiveDoc: app.activeDoc !== null,
    onJobCompleted: (docId, title, shouldSelect) => {
      if (shouldSelect) {
        clipQueue.setActiveTaskId(null);
        app.setActiveId(docId);
      }
      void app.refreshAll();
      app.showToast(`视频任务完成：「${title}」`);
    },
    showToast: app.showToast,
  });
  const ws = useWorkspaceLayout();
  const { theme, preferences } = useSyncExternalStore(appearance.subscribe, appearance.getSnapshot);
  const [editMode, setEditMode] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId | null>(null);
  const flushEditRef = useRef<(() => Promise<boolean>) | null>(null);
  const showingTaskView = Boolean(clipQueue.activeTask || videoQueue.activeJob);
  const docIds = useMemo(() => app.docs.map((d) => d.id), [app.docs]);
  const history = useDocHistory(showingTaskView ? null : (app.activeDoc?.id ?? null), docIds);
  const activeDocExcerpt = useMemo(
    () => (app.activeDoc ? excerptFromMarkdown(app.activeDoc.contentMd) : undefined),
    [app.activeDoc],
  );

  const guardEditExit = useCallback(
    (onProceed: () => void, failMessage: string): void => {
      if (editMode && flushEditRef.current) {
        void flushEditRef
          .current()
          .then((saved) => (saved ? onProceed() : app.showToast(failMessage)));
        return;
      }
      onProceed();
    },
    [app, editMode],
  );

  const handleSelectDoc = useCallback(
    (target: string | (() => string | null)): void => {
      guardEditExit(() => {
        // History moves only once the editor has accepted the navigation.
        const id = typeof target === 'string' ? target : target();
        if (!id) return;
        clipQueue.setActiveTaskId(null);
        videoQueue.setActiveJobId(null);
        app.setActiveId(id);
        setEditMode(false);
        if (ws.layout.sidebarOverlay) ws.closeOverlaySidebar();
      }, '保存失败，已留在编辑现场，请重试后再切换文档');
    },
    [app, clipQueue, guardEditExit, videoQueue, ws],
  );

  const handleGoBack = useCallback(() => {
    if (history.canGoBack) handleSelectDoc(history.goBack);
  }, [handleSelectDoc, history]);

  const handleGoForward = useCallback(() => {
    if (history.canGoForward) handleSelectDoc(history.goForward);
  }, [handleSelectDoc, history]);

  useWorkspaceShortcuts({
    captureOpen,
    searchOpen,
    settingsOpen: Boolean(settingsSection),
    onToggleSearch: useCallback(() => setSearchOpen((prev) => !prev), []),
    onOpenCapture: useCallback(() => setCaptureOpen(true), []),
    onOpenSettings: useCallback(() => setSettingsSection('appearance'), []),
    onGoBack: handleGoBack,
    onGoForward: handleGoForward,
  });

  function updateAppearance(change: Partial<Appearance>): void {
    if (!appearance.update(change)) {
      app.showToast('外观已更新，但未能保存到本机。重启后将恢复原设置。');
    }
  }

  const handleCopyText = useCallback(
    (text: string, label: string): void => {
      void navigator.clipboard
        ?.writeText(text)
        .then(() => app.showToast(`已复制${label}`))
        .catch(() => app.showToast(`复制${label}失败`));
    },
    [app],
  );

  const handleDeleteDocById = useCallback((id: string) => void app.deleteDoc(id), [app]);

  const toast = app.toastMessage && (
    <div role="status" className="toast-banner" onClick={app.dismissToast}>
      <span className="status-dot toast-dot" />
      <span>{app.toastMessage}</span>
    </div>
  );

  const hasDockedSidebar = ws.layout.sidebarVisible && !ws.layout.sidebarOverlay;
  const sidebarNode = (
    <Sidebar
      docs={app.docs}
      clipTasks={clipQueue.tasks}
      videoJobs={videoQueue.jobs}
      activeDocId={app.activeDoc?.id ?? null}
      activeDocExcerpt={activeDocExcerpt}
      activeTaskId={clipQueue.activeTaskId}
      activeVideoJobId={videoQueue.activeJobId}
      filterKind={app.filterKind}
      authState={app.authState}
      syncStatus={app.syncStatus}
      settings={app.settings}
      syncing={app.syncing}
      width={ws.prefs.sidebarWidth}
      overlay={ws.layout.sidebarOverlay}
      hoverPreview={preferences.hoverPreview}
      onCloseOverlay={ws.closeOverlaySidebar}
      onSelectDoc={handleSelectDoc}
      onDeleteDoc={handleDeleteDocById}
      onCopyText={handleCopyText}
      onSelectTask={(taskId) =>
        guardEditExit(() => {
          videoQueue.setActiveJobId(null);
          clipQueue.setActiveTaskId(taskId);
          setEditMode(false);
        }, '保存失败，已留在编辑现场，请重试后再切换条目')
      }
      onSelectVideoJob={(jobId) =>
        guardEditExit(() => {
          clipQueue.setActiveTaskId(null);
          videoQueue.setActiveJobId(jobId);
          setEditMode(false);
        }, '保存失败，已留在编辑现场，请重试后再切换条目')
      }
      onCancelVideoJob={(id) => void videoQueue.cancelVideoJob(id)}
      onRetryVideoJob={(id) => void videoQueue.retryVideoJob(id)}
      onDismissVideoJob={(id) => void videoQueue.dismissVideoJob(id)}
      onFilterChange={app.setFilterKind}
      onOpenCapture={() => setCaptureOpen(true)}
      onOpenSettings={setSettingsSection}
      onSyncNow={() => void app.syncNow()}
    />
  );

  const mainContent = app.loading ? (
    <div className="workspace-loading">加载工作区...</div>
  ) : clipQueue.activeTask ? (
    <ClipTaskView
      task={clipQueue.activeTask}
      onCancel={(id) => void clipQueue.cancelClipTask(id)}
      onRetry={(id) => void clipQueue.retryClipTask(id)}
      onDismiss={(id) => void clipQueue.dismissClipTask(id)}
      onCopyUrl={(url) => handleCopyText(url, '链接')}
    />
  ) : videoQueue.activeJob ? (
    <VideoJobView
      job={videoQueue.activeJob}
      onCancel={(id) => void videoQueue.cancelVideoJob(id)}
      onRetry={(id) => void videoQueue.retryVideoJob(id)}
      onDismiss={(id) => void videoQueue.dismissVideoJob(id)}
      onCopySource={(text) => handleCopyText(text, '来源信息')}
      onOpenDoc={handleSelectDoc}
      onOpenBrowser={(url) => {
        const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;
        void window.clipopoBridge?.openBrowserWindow({ url: target }).then((res) => {
          if (res && !res.ok) app.showToast(res.error.message);
        });
      }}
    />
  ) : (
    <DocumentCanvas
      showMiniToc={preferences.miniToc}
      key={app.activeDoc?.id ?? 'empty'}
      doc={app.activeDoc}
      settings={app.settings}
      wideMode={preferences.wide}
      editMode={editMode}
      onAutoSave={(docId, title, contentMd) =>
        app.updateDoc({ id: docId, title, contentMd }, { silent: true })
      }
      onExitEdit={() => setEditMode(false)}
      onUpdateTags={(tags) => {
        if (app.activeDoc) void app.updateDoc({ id: app.activeDoc.id, tags });
      }}
      onOpenCapture={() => setCaptureOpen(true)}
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
      onRegenerateNote={(docId, noteStyle) => void videoQueue.regenerateVideoNote(docId, noteStyle)}
      onError={app.showToast}
      onActiveHeadingChange={setActiveHeadingId}
      flushRef={flushEditRef}
    />
  );

  return (
    <div className="app-shell">
      <HeaderBar
        compact={ws.compactHeader}
        doc={showingTaskView ? null : app.activeDoc}
        sidebarCollapsed={!ws.layout.sidebarVisible}
        sidebarOverlay={ws.layout.sidebarOverlay}
        sidebarWidth={ws.prefs.sidebarWidth}
        inspectorOpen={ws.layout.inspectorVisible}
        wideMode={preferences.wide}
        editMode={editMode}
        theme={theme}
        canGoBack={history.canGoBack}
        canGoForward={history.canGoForward}
        onExpandSidebar={ws.expandSidebar}
        onToggleSidebar={ws.toggleSidebar}
        onGoBack={handleGoBack}
        onGoForward={handleGoForward}
        onOpenSearch={() => setSearchOpen(true)}
        onToggleInspector={ws.toggleInspector}
        onToggleWideMode={() => updateAppearance({ wide: !preferences.wide })}
        onToggleEditMode={() =>
          editMode
            ? guardEditExit(
                () => setEditMode(false),
                '保存失败，已留在编辑现场，请重试后再退出编辑',
              )
            : setEditMode(true)
        }
        onToggleTheme={() => updateAppearance({ theme: theme === 'light' ? 'dark' : 'light' })}
        onDeleteDoc={() => {
          if (app.activeDoc) handleDeleteDocById(app.activeDoc.id);
        }}
        onCopyText={handleCopyText}
        readyUpdate={appUpdate.readyUpdate}
        applyingUpdate={appUpdate.applyingUpdate}
        onApplyUpdate={() => void appUpdate.applyUpdate()}
      />

      <div className="workspace-row">
        {ws.layout.sidebarVisible && ws.layout.sidebarOverlay && (
          <>
            <button
              type="button"
              className="sidebar-overlay-scrim"
              aria-label="关闭侧边栏"
              onClick={ws.closeOverlaySidebar}
            />
            {sidebarNode}
          </>
        )}
        {hasDockedSidebar && (
          <>
            {sidebarNode}
            <ResizeHandle
              label="调整侧边栏宽度"
              side="left"
              value={ws.prefs.sidebarWidth}
              min={SIDEBAR_MIN}
              max={SIDEBAR_MAX}
              defaultValue={SIDEBAR_DEFAULT}
              onChange={ws.setSidebarWidth}
            />
          </>
        )}
        <div className="workspace-body" data-left-gap={!hasDockedSidebar || undefined}>
          {mainContent}
        </div>
        {ws.layout.inspectorVisible && !showingTaskView && !ws.layout.inspectorOverlay && (
          <ResizeHandle
            label="调整信息面板宽度"
            side="right"
            value={ws.prefs.inspectorWidth}
            min={INSPECTOR_MIN}
            max={INSPECTOR_MAX}
            defaultValue={INSPECTOR_DEFAULT}
            onChange={ws.setInspectorWidth}
          />
        )}
        {ws.layout.inspectorVisible && !showingTaskView && (
          <RightOutlinePanel
            doc={app.activeDoc}
            settings={app.settings}
            activeHeadingId={activeHeadingId}
            width={ws.prefs.inspectorWidth}
            overlay={ws.layout.inspectorOverlay}
            onCopyText={handleCopyText}
            onClose={() => ws.setInspectorOpen(false)}
          />
        )}
      </div>

      <WorkspaceModals
        app={app}
        clipQueue={clipQueue}
        videoQueue={videoQueue}
        preferences={preferences}
        editMode={editMode}
        flushEditRef={flushEditRef}
        searchOpen={searchOpen}
        captureOpen={captureOpen}
        settingsSection={settingsSection}
        toast={toast}
        onUpdateAppearance={updateAppearance}
        onCloseSearch={() => setSearchOpen(false)}
        onCloseCapture={() => setCaptureOpen(false)}
        onCloseSettings={() => setSettingsSection(null)}
        onSelectDoc={handleSelectDoc}
        onEnterEdit={() => setEditMode(true)}
      />
    </div>
  );
}
