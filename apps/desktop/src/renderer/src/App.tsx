import { useRef, useState, useSyncExternalStore, type JSX } from 'react';
import { appearance } from './appearance/bootstrap.js';
import type { Appearance } from './appearance/preferences.js';
import { CaptureModal } from './components/CaptureModal.js';
import { ClipTaskView } from './components/ClipTaskView.js';
import { DocumentCanvas } from './components/DocumentCanvas.js';
import { HeaderBar } from './components/HeaderBar.js';
import { RightOutlinePanel } from './components/RightOutlinePanel.js';
import { SettingsPage, type SettingsSectionId } from './components/settings/SettingsPage.js';
import { Sidebar } from './components/Sidebar.js';
import { VideoJobView } from './components/VideoJobView.js';
import { useAppUpdate } from './hooks/useAppUpdate.js';
import { useClipopoApp } from './hooks/useClipopoApp.js';
import { useClipQueue } from './hooks/useClipQueue.js';
import { useGlobalErrorReporter } from './hooks/useGlobalErrorReporter.js';
import { useVideoQueue } from './hooks/useVideoQueue.js';

export function App(): JSX.Element {
  useGlobalErrorReporter();

  const app = useClipopoApp();
  const appUpdate = useAppUpdate(app.showToast);
  const clipQueue = useClipQueue({
    hasActiveDoc: app.activeDoc !== null,
    onTaskCompleted: (docId, title, shouldSelect) => {
      if (shouldSelect) {
        app.setActiveId(docId);
      }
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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const { theme, preferences } = useSyncExternalStore(appearance.subscribe, appearance.getSnapshot);
  const [editMode, setEditMode] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId | null>(null);
  const flushEditRef = useRef<(() => Promise<boolean>) | null>(null);

  function updateAppearance(change: Partial<Appearance>): void {
    if (!appearance.update(change)) {
      app.showToast('外观已更新，但未能保存到本机。重启后将恢复原设置。');
    }
  }

  function handleSelectDoc(id: string): void {
    if (editMode && flushEditRef.current) {
      void flushEditRef.current().then((saved) => {
        if (saved) {
          clipQueue.setActiveTaskId(null);
          videoQueue.setActiveJobId(null);
          app.setActiveId(id);
          setEditMode(false);
        } else {
          // 保存失败时留在编辑态，编辑器不卸载，未保存内容不丢。
          app.showToast('保存失败，已留在编辑现场，请重试后再切换文档');
        }
      });
      return;
    }
    clipQueue.setActiveTaskId(null);
    videoQueue.setActiveJobId(null);
    app.setActiveId(id);
    setEditMode(false);
  }

  function handleSelectTask(taskId: string): void {
    if (editMode && flushEditRef.current) {
      void flushEditRef.current().then((saved) => {
        if (saved) {
          videoQueue.setActiveJobId(null);
          clipQueue.setActiveTaskId(taskId);
          setEditMode(false);
        } else {
          app.showToast('保存失败，已留在编辑现场，请重试后再切换条目');
        }
      });
      return;
    }
    videoQueue.setActiveJobId(null);
    clipQueue.setActiveTaskId(taskId);
    setEditMode(false);
  }

  function handleSelectVideoJob(jobId: string): void {
    if (editMode && flushEditRef.current) {
      void flushEditRef.current().then((saved) => {
        if (saved) {
          clipQueue.setActiveTaskId(null);
          videoQueue.setActiveJobId(jobId);
          setEditMode(false);
        } else {
          app.showToast('保存失败，已留在编辑现场，请重试后再切换条目');
        }
      });
      return;
    }
    clipQueue.setActiveTaskId(null);
    videoQueue.setActiveJobId(jobId);
    setEditMode(false);
  }

  function handleToggleEditMode(): void {
    if (editMode && flushEditRef.current) {
      void flushEditRef.current().then((saved) => {
        if (saved) {
          setEditMode(false);
        } else {
          app.showToast('保存失败，已留在编辑现场，请重试后再退出编辑');
        }
      });
      return;
    }
    setEditMode((prev) => !prev);
  }

  function handleCopyText(text: string, label: string): void {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => app.showToast(`已复制${label}`))
      .catch(() => app.showToast(`复制${label}失败`));
  }

  const toast = app.toastMessage && (
    <div role="status" className="toast-banner" onClick={app.dismissToast}>
      <span className="status-dot" style={{ background: 'var(--accent)' }} />
      <span>{app.toastMessage}</span>
    </div>
  );

  const showingTaskView = Boolean(clipQueue.activeTask || videoQueue.activeJob);

  return (
    <div className="app-shell">
      {!sidebarCollapsed && (
        <Sidebar
          docs={app.docs}
          clipTasks={clipQueue.tasks}
          videoJobs={videoQueue.jobs}
          activeDocId={app.activeDoc?.id ?? null}
          activeTaskId={clipQueue.activeTaskId}
          activeVideoJobId={videoQueue.activeJobId}
          filterKind={app.filterKind}
          searchQuery={app.searchQuery}
          authState={app.authState}
          syncStatus={app.syncStatus}
          settings={app.settings}
          syncing={app.syncing}
          onCollapse={() => setSidebarCollapsed(true)}
          onSelectDoc={handleSelectDoc}
          onSelectTask={handleSelectTask}
          onSelectVideoJob={handleSelectVideoJob}
          onCancelVideoJob={(id) => void videoQueue.cancelVideoJob(id)}
          onRetryVideoJob={(id) => void videoQueue.retryVideoJob(id)}
          onDismissVideoJob={(id) => void videoQueue.dismissVideoJob(id)}
          onFilterChange={app.setFilterKind}
          onSearchChange={app.setSearchQuery}
          onOpenCapture={() => setCaptureOpen(true)}
          onOpenSettings={(section) => setSettingsSection(section)}
          onSyncNow={() => void app.syncNow()}
        />
      )}

      <div className="main-col">
        <HeaderBar
          doc={showingTaskView ? null : app.activeDoc}
          sidebarCollapsed={sidebarCollapsed}
          inspectorOpen={inspectorOpen}
          wideMode={preferences.wide}
          editMode={editMode}
          theme={theme}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onToggleInspector={() => setInspectorOpen((prev) => !prev)}
          onToggleWideMode={() => updateAppearance({ wide: !preferences.wide })}
          onToggleEditMode={handleToggleEditMode}
          onToggleTheme={() => updateAppearance({ theme: theme === 'light' ? 'dark' : 'light' })}
          onDeleteDoc={() => {
            if (!app.activeDoc) return;
            void app.deleteDoc(app.activeDoc.id);
          }}
          onCopyText={handleCopyText}
          readyUpdate={appUpdate.readyUpdate}
          applyingUpdate={appUpdate.applyingUpdate}
          onApplyUpdate={() => void appUpdate.applyUpdate()}
        />

        <div className="workspace-body">
          {app.loading ? (
            <div
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--muted)',
              }}
            >
              加载工作区...
            </div>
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
                  if (res && !res.ok) {
                    app.showToast(res.error.message);
                  }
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
                if (!app.activeDoc) return;
                void app.updateDoc({ id: app.activeDoc.id, tags });
              }}
              onOpenCapture={() => setCaptureOpen(true)}
              onArchiveMedia={(docId, mediaId) => void videoQueue.archiveVideoMedia(docId, mediaId)}
              onReleaseMedia={(docId, mediaId) => {
                void videoQueue.releaseVideoMedia(docId, mediaId).then((updated) => {
                  if (updated) {
                    void app.refreshAll();
                  }
                });
              }}
              onAttachLocalMedia={(docId, mediaId) => {
                void videoQueue.attachLocalVideoMedia(docId, mediaId).then((updated) => {
                  if (updated) {
                    void app.refreshAll();
                  }
                });
              }}
              onRegenerateNote={(docId, noteStyle) => {
                void videoQueue.regenerateVideoNote(docId, noteStyle);
              }}
              onError={app.showToast}
              flushRef={flushEditRef}
            />
          )}

          {inspectorOpen && !showingTaskView && (
            <RightOutlinePanel doc={app.activeDoc} onClose={() => setInspectorOpen(false)} />
          )}
        </div>
      </div>

      {captureOpen && (
        <CaptureModal
          toast={toast}
          localOnly={app.settings?.defaultSyncPolicy === 'local_only'}
          activeTaskCount={
            clipQueue.tasks.filter((t) => t.status === 'running' || t.status === 'queued').length +
            videoQueue.jobs.filter((j) => j.status === 'running' || j.status === 'queued').length
          }
          onClose={() => setCaptureOpen(false)}
          onEnqueueClips={clipQueue.enqueueClips}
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
              setEditMode(true);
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
          onAppearanceChange={updateAppearance}
          authState={app.authState}
          settings={app.settings}
          authProfiles={app.authProfiles}
          onClose={() => setSettingsSection(null)}
          onRegister={app.register}
          onLogin={app.login}
          onLoginWithProfile={app.loginWithProfile}
          onDeleteAuthProfile={app.deleteAuthProfile}
          onLogout={app.logout}
          onSyncNow={app.syncNow}
          onSetMirrorConfig={app.setMirrorConfig}
          onPickMirrorDir={app.pickMirrorDir}
          onMirrorAll={app.mirrorAll}
          onCleanupOrphanBlobs={app.cleanupOrphanBlobs}
        />
      )}

      {!settingsSection && !captureOpen && toast}
    </div>
  );
}
