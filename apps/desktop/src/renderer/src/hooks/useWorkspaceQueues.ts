import { useClipQueue } from './useClipQueue.js';
import { useVideoQueue } from './useVideoQueue.js';
import type { useClipopoApp } from './useClipopoApp.js';
import type { DesktopSession } from './useDesktopSession.js';

function videoToastTitle(title: string) {
  const characters = Array.from(title);
  return characters.length > 40 ? characters.slice(0, 40).join('') + '…' : title;
}

export function useWorkspaceQueues(
  app: ReturnType<typeof useClipopoApp>,
  session: DesktopSession,
  editMode: boolean,
) {
  const clipQueue = useClipQueue({
    accountKey: session.accountKey,
    hasActiveDoc: app.activeDoc !== null,
    onTaskCompleted: ({ docId, title, degradedReasons }, shouldSelect) => {
      if (shouldSelect && !editMode) app.setActiveId(docId);
      void app.refreshAll();
      app.showToast(
        degradedReasons?.length
          ? `视频笔记已保存，${degradedReasons.join('、')} ·「${videoToastTitle(title)}」`
          : `剪藏完成：「${title}」`,
      );
    },
    showToast: app.showToast,
  });
  const videoQueue = useVideoQueue({
    hasActiveDoc: app.activeDoc !== null,
    onJobCompleted: (docId, title, shouldSelect, warning) => {
      if (shouldSelect && !editMode) {
        clipQueue.setActiveTaskId(null);
        app.setActiveId(docId);
      }
      void app.refreshAll();
      app.showToast(`${warning ?? '视频任务完成'}：「${title}」`);
    },
    showToast: app.showToast,
  });
  return { clipQueue, videoQueue };
}
