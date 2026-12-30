import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type JSX } from 'react';
import { appearance } from './appearance/bootstrap.js';
import type { Appearance } from './appearance/preferences.js';
import {
  INSPECTOR_DEFAULT,
  INSPECTOR_MIN,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
} from './appearance/workspace-layout.js';
import { HeaderBar } from './components/HeaderBar.js';
import { ReadOnlyNotice } from './components/ReadOnlyNotice.js';
import { ResizeHandle } from './components/ResizeHandle.js';
import { RightOutlinePanel } from './components/RightOutlinePanel.js';
import type { SettingsSectionId } from './components/settings/SettingsPage.js';
import { Sidebar } from './components/Sidebar.js';
import { WorkspaceMain } from './components/WorkspaceMain.js';
import { WorkspaceModals } from './components/WorkspaceModals.js';
import { useAppUpdate } from './hooks/useAppUpdate.js';
import { useClipopoApp } from './hooks/useClipopoApp.js';
import { useClipQueue } from './hooks/useClipQueue.js';
import { useDocHistory } from './hooks/useDocHistory.js';
import { useGlobalErrorReporter } from './hooks/useGlobalErrorReporter.js';
import { useReparseActions } from './hooks/useReparseActions.js';
import { useVideoQueue } from './hooks/useVideoQueue.js';
import { useCopyText, useWorkspaceShortcuts } from './hooks/useWorkspaceEffects.js';
import { useWorkspaceLayout } from './hooks/useWorkspaceLayout.js';

export function App(): JSX.Element {
  useGlobalErrorReporter();
  const [editMode, setEditMode] = useState(false);
  const app = useClipopoApp(editMode);
  const readOnly = app.readOnly || Boolean(app.activeDoc && app.activeDoc.syncStatus !== 'synced');
  const appUpdate = useAppUpdate(app.showToast);
  const clipQueue = useClipQueue({
    hasActiveDoc: app.activeDoc !== null,
    onTaskCompleted: (docId, title, shouldSelect) => {
      if (shouldSelect && !editMode) app.setActiveId(docId);
      void app.refreshAll();
      app.showToast(`剪藏完成：「${title}」`);
    },
    showToast: app.showToast,
  });
  const videoQueue = useVideoQueue({
    hasActiveDoc: app.activeDoc !== null,
    onJobCompleted: (docId, title, shouldSelect) => {
      if (shouldSelect && !editMode) {
        clipQueue.setActiveTaskId(null);
        app.setActiveId(docId);
      }
      void app.refreshAll();
      app.showToast(`视频任务完成：「${title}」`);
    },
    showToast: app.showToast,
  });
  const ws = useWorkspaceLayout();
  const inspectorToggle = useRef<HTMLButtonElement>(null);
  const { theme, preferences } = useSyncExternalStore(appearance.subscribe, appearance.getSnapshot);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId | null>(null);
  const flushEditRef = useRef<(() => Promise<boolean>) | null>(null);
  const showingTaskView = Boolean(clipQueue.activeTask || videoQueue.activeJob);
  const docIds = useMemo(() => app.docs.map((d) => d.id), [app.docs]);
  const history = useDocHistory(showingTaskView ? null : (app.activeDoc?.id ?? null), docIds);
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
    onOpenCapture: useCallback(() => {
      if (!app.readOnly) setCaptureOpen(true);
    }, [app.readOnly]),
    onOpenSettings: useCallback(() => setSettingsSection('appearance'), []),
    onGoBack: handleGoBack,
    onGoForward: handleGoForward,
  });

  function updateAppearance(change: Partial<Appearance>): void {
    if (!appearance.update(change)) {
      app.showToast('外观已更新，但未能保存到本机。重启后将恢复原设置。');
    }
  }

  const handleCopyText = useCopyText(app.showToast);

  const handleDeleteDocById = (id: string) => {
    if (id !== app.activeDoc?.id) {
      void app.deleteDoc(id);
      return;
    }
    guardEditExit(() => {
      setEditMode(false);
      void app.deleteDoc(id);
    }, '草稿还未保存，请重试后再删除。');
  };

  const handleSelectClipTask = useCallback(
    (taskId: string) =>
      guardEditExit(() => {
        videoQueue.setActiveJobId(null);
        clipQueue.setActiveTaskId(taskId);
        setEditMode(false);
      }, '保存失败，已留在编辑现场，请重试后再切换条目'),
    [clipQueue, guardEditExit, videoQueue],
  );

  const handleSelectVideoJob = useCallback(
    (jobId: string) =>
      guardEditExit(() => {
        clipQueue.setActiveTaskId(null);
        videoQueue.setActiveJobId(jobId);
        setEditMode(false);
      }, '保存失败，已留在编辑现场，请重试后再切换条目'),
    [clipQueue, guardEditExit, videoQueue],
  );

  const reparse = useReparseActions({
    activeDoc: app.activeDoc,
    editMode,
    flushEditRef,
    setEditMode,
    clipTasks: clipQueue.tasks,
    videoJobs: videoQueue.jobs,
    reparseArticleDoc: clipQueue.reparseArticleDoc,
    regenerateVideoNote: videoQueue.regenerateVideoNote,
    cancelClipTask: clipQueue.cancelClipTask,
    cancelVideoJob: videoQueue.cancelVideoJob,
    onInspectClipTask: handleSelectClipTask,
    onInspectVideoJob: handleSelectVideoJob,
    showToast: app.showToast,
  });

  const toast = app.toastMessage && (
    <div role="status" className="toast-banner" onClick={app.dismissToast}>
      <span className="status-dot toast-dot" />
      <span>{app.toastMessage}</span>
    </div>
  );

  const hasDockedSidebar = ws.layout.sidebarVisible && !ws.layout.sidebarOverlay;
  const sidebarNode = (
    <Sidebar
      key={app.authState?.user?.id}
      docs={app.docs}
      readOnly={app.readOnly}
      onMoveDoc={(id, folderPath) => app.updateMetadata({ id, folderPath })}
      onRestored={app.refreshAll}
      clipTasks={clipQueue.tasks}
      videoJobs={videoQueue.jobs}
      activeDocId={app.activeDoc?.id ?? null}
      activeTaskId={clipQueue.activeTaskId}
      activeVideoJobId={videoQueue.activeJobId}
      filterKind={app.filterKind}
      authState={app.authState}
      syncStatus={app.syncStatus}
      settings={app.settings}
      syncing={app.syncing}
      width={ws.prefs.sidebarWidth}
      visible={ws.layout.sidebarVisible}
      overlay={ws.layout.sidebarOverlay}
      hoverPreview={preferences.hoverPreview}
      onCloseOverlay={ws.closeOverlaySidebar}
      onSelectDoc={handleSelectDoc}
      onDeleteDoc={handleDeleteDocById}
      onCopyText={handleCopyText}
      onReparseDoc={reparse.openReparseById}
      onSelectTask={handleSelectClipTask}
      onCancelTask={(id) => void clipQueue.cancelClipTask(id)}
      onRetryTask={(id) => void clipQueue.retryClipTask(id)}
      onDismissTask={(id) => void clipQueue.dismissClipTask(id)}
      onSelectVideoJob={handleSelectVideoJob}
      onCancelVideoJob={(id) => void videoQueue.cancelVideoJob(id)}
      onRetryVideoJob={(id) => void videoQueue.retryVideoJob(id)}
      onDismissVideoJob={(id) => void videoQueue.dismissVideoJob(id)}
      onFilterChange={app.setFilterKind}
      onOpenCapture={() => setCaptureOpen(true)}
      onOpenSettings={setSettingsSection}
      onSyncNow={() => void app.syncNow()}
    />
  );

  return (
    <div className="app-shell">
      <HeaderBar
        compact={ws.compactHeader}
        readOnly={readOnly}
        onRollback={app.rollbackDoc}
        doc={showingTaskView ? null : app.activeDoc}
        sidebarCollapsed={!ws.layout.sidebarVisible}
        sidebarOverlay={ws.layout.sidebarOverlay}
        sidebarWidth={ws.prefs.sidebarWidth}
        inspectorOpen={ws.layout.inspectorVisible && !showingTaskView}
        inspectorToggleRef={inspectorToggle}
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
        isReparsing={Boolean(reparse.activeDocReparse)}
        onOpenReparse={() => {
          if (app.activeDoc) reparse.openReparseForDoc(app.activeDoc);
        }}
        updateView={appUpdate.updateView}
        applyingUpdate={appUpdate.applyingUpdate}
        onApplyUpdate={() => void appUpdate.applyUpdate()}
      />

      <ReadOnlyNotice app={app} onLogin={() => setSettingsSection('account')} />
      <div className="workspace-row">
        {ws.layout.sidebarVisible && ws.layout.sidebarOverlay && (
          <button
            type="button"
            className="sidebar-overlay-scrim"
            aria-label="关闭侧边栏"
            onClick={ws.closeOverlaySidebar}
          />
        )}
        {sidebarNode}
        {hasDockedSidebar && (
          <ResizeHandle
            label="调整侧边栏宽度"
            side="left"
            value={ws.prefs.sidebarWidth}
            min={SIDEBAR_MIN}
            max={SIDEBAR_MAX}
            defaultValue={SIDEBAR_DEFAULT}
            onChange={ws.setSidebarWidth}
          />
        )}
        <div className="workspace-body" data-left-gap={!hasDockedSidebar || undefined}>
          <WorkspaceMain
            app={app}
            clipQueue={clipQueue}
            videoQueue={videoQueue}
            reparse={reparse}
            preferences={preferences}
            editMode={editMode}
            flushEditRef={flushEditRef}
            onExitEdit={() => setEditMode(false)}
            onOpenCapture={() => setCaptureOpen(true)}
            onSelectDoc={handleSelectDoc}
            onCopyText={handleCopyText}
            onActiveHeadingChange={setActiveHeadingId}
          />
        </div>
        {ws.layout.inspectorVisible && !showingTaskView && !ws.layout.inspectorOverlay && (
          <ResizeHandle
            label="调整信息面板宽度"
            side="right"
            value={ws.prefs.inspectorWidth}
            min={INSPECTOR_MIN}
            max={ws.inspectorMax}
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
            isReparsing={Boolean(reparse.activeDocReparse)}
            onCopyText={handleCopyText}
            onOpenReparse={
              readOnly
                ? undefined
                : () => {
                    if (app.activeDoc) reparse.openReparseForDoc(app.activeDoc);
                  }
            }
            onClose={() => {
              ws.setInspectorOpen(false);
              inspectorToggle.current?.focus({ preventScroll: true });
            }}
          />
        )}
      </div>

      <WorkspaceModals
        app={app}
        clipQueue={clipQueue}
        videoQueue={videoQueue}
        reparse={reparse}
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
        onExitEdit={() => setEditMode(false)}
      />
    </div>
  );
}
