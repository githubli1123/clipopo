import type { SyncPolicy } from '@clipopo/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClipTaskDto } from '../../../shared/ipc.js';
import { requireBridge, runGuarded } from './clipopoAppActions.js';

export interface UseClipQueueOptions {
  readonly hasActiveDoc: boolean;
  readonly onTaskCompleted: (docId: string, title: string, shouldSelect: boolean) => void;
  readonly showToast: (msg: string) => void;
}

export interface ClipQueueState {
  readonly tasks: ClipTaskDto[];
  readonly activeTaskId: string | null;
  readonly activeTask: ClipTaskDto | null;
  readonly setActiveTaskId: (id: string | null) => void;
  readonly enqueueClips: (urls: string[], syncPolicy: SyncPolicy) => Promise<boolean>;
  readonly cancelClipTask: (taskId: string) => Promise<void>;
  readonly retryClipTask: (taskId: string) => Promise<void>;
  readonly dismissClipTask: (taskId: string) => Promise<void>;
}

export function useClipQueue(options: UseClipQueueOptions): ClipQueueState {
  const { hasActiveDoc, onTaskCompleted, showToast } = options;
  const [tasks, setTasks] = useState<ClipTaskDto[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);

  const activeTaskIdRef = useRef<string | null>(null);
  const hasActiveDocRef = useRef(hasActiveDoc);
  const onTaskCompletedRef = useRef(onTaskCompleted);
  const showToastRef = useRef(showToast);

  useEffect(() => {
    activeTaskIdRef.current = activeTaskId;
  }, [activeTaskId]);

  useEffect(() => {
    hasActiveDocRef.current = hasActiveDoc;
  }, [hasActiveDoc]);

  useEffect(() => {
    onTaskCompletedRef.current = onTaskCompleted;
  }, [onTaskCompleted]);

  useEffect(() => {
    showToastRef.current = showToast;
  }, [showToast]);

  useEffect(() => {
    let cancelled = false;
    const bridge = window.clipopoBridge;
    if (!bridge) {
      return undefined;
    }

    void bridge
      .listClipTasks()
      .then((res) => {
        if (!cancelled && res.ok) {
          setTasks(res.value);
        }
      })
      .catch(() => undefined);

    const unsub = bridge.onClipQueueUpdate((event) => {
      if (cancelled) {
        return;
      }
      setTasks(event.tasks);

      if (event.completed) {
        const shouldSelect = activeTaskIdRef.current === event.completed.taskId;
        if (shouldSelect) {
          setActiveTaskId(null);
        }
        onTaskCompletedRef.current(event.completed.docId, event.completed.title, shouldSelect);
      } else if (event.failed) {
        showToastRef.current(`采集失败：「${event.failed.title}」`);
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  const enqueueClips = useCallback(
    async (urls: string[], syncPolicy: SyncPolicy): Promise<boolean> =>
      runGuarded(
        async () => {
          const res = await requireBridge().enqueueClips({ urls, syncPolicy });
          if (!res.ok) {
            showToast(res.error.message);
            return false;
          }
          const { enqueued, skippedDuplicates } = res.value;
          if (enqueued.length === 0 && skippedDuplicates > 0) {
            showToast('所填链接已在采集队列中，无需重复添加');
            return true;
          }
          const dupNote =
            skippedDuplicates > 0 ? `，已跳过 ${String(skippedDuplicates)} 条重复` : '';
          showToast(
            enqueued.length === 1
              ? `已加入后台采集队列${dupNote}`
              : `已加入后台采集队列（${String(enqueued.length)} 篇${dupNote}）`,
          );
          if (!hasActiveDocRef.current && activeTaskIdRef.current === null && enqueued[0]) {
            setActiveTaskId(enqueued[0].id);
          }
          return true;
        },
        showToast,
        false,
      ),
    [showToast],
  );

  const cancelClipTask = useCallback(
    (taskId: string) =>
      runGuarded(
        async () => {
          const res = await requireBridge().cancelClipTask(taskId);
          if (!res.ok) {
            showToast(res.error.message);
            return;
          }
          if (activeTaskIdRef.current === taskId) {
            setActiveTaskId(null);
          }
          showToast('已取消采集任务');
        },
        showToast,
        undefined,
      ),
    [showToast],
  );

  const retryClipTask = useCallback(
    (taskId: string) =>
      runGuarded(
        async () => {
          const res = await requireBridge().retryClipTask(taskId);
          if (!res.ok) {
            showToast(res.error.message);
            return;
          }
          if (res.value) {
            showToast('已重新加入采集队列');
          }
        },
        showToast,
        undefined,
      ),
    [showToast],
  );

  const dismissClipTask = useCallback(
    (taskId: string) =>
      runGuarded(
        async () => {
          const res = await requireBridge().dismissClipTask(taskId);
          if (!res.ok) {
            showToast(res.error.message);
            return;
          }
          if (activeTaskIdRef.current === taskId) {
            setActiveTaskId(null);
          }
        },
        showToast,
        undefined,
      ),
    [showToast],
  );

  const activeTask = activeTaskId ? (tasks.find((t) => t.id === activeTaskId) ?? null) : null;

  return {
    tasks,
    activeTaskId,
    activeTask,
    setActiveTaskId,
    enqueueClips,
    cancelClipTask,
    retryClipTask,
    dismissClipTask,
  };
}
