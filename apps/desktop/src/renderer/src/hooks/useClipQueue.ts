import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ClipEnqueueInput,
  ClipEnqueueResult,
  ClipQueueUpdateEvent,
  ClipReparseInput,
  ClipTaskDto,
  VerifyTask,
} from '../../../shared/ipc.js';
import { requireBridge, runGuarded, toErrorMessage } from './clipopoAppActions.js';

export interface UseClipQueueOptions {
  readonly accountKey: string | null;
  readonly hasActiveDoc: boolean;
  readonly onTaskCompleted: (
    completed: NonNullable<ClipQueueUpdateEvent['completed']>,
    shouldSelect: boolean,
  ) => void;
  readonly showToast: (msg: string) => void;
}

export interface ClipQueueState {
  readonly tasks: ClipTaskDto[];
  readonly activeTaskId: string | null;
  readonly activeTask: ClipTaskDto | null;
  readonly setActiveTaskId: (id: string | null) => void;
  readonly enqueueClips: (input: ClipEnqueueInput) => Promise<ClipEnqueueResult>;
  readonly reparseArticleDoc: (
    input: ClipReparseInput,
    inspect: (taskId: string) => void,
  ) => Promise<boolean>;
  readonly verifyClipTask: (input: VerifyTask) => Promise<void>;
  readonly cancelClipTask: (taskId: string) => Promise<void>;
  readonly retryClipTask: (taskId: string) => Promise<void>;
  readonly dismissClipTask: (taskId: string) => Promise<void>;
}

export function useClipQueue(options: UseClipQueueOptions): ClipQueueState {
  const { accountKey, hasActiveDoc, onTaskCompleted, showToast } = options;
  const account = useRef(accountKey);
  const [tasks, setTasks] = useState<ClipTaskDto[]>([]);
  const [activeTaskId, selectTask] = useState<string | null>(null);

  const activeTaskIdRef = useRef<string | null>(null);
  const hasActiveDocRef = useRef(hasActiveDoc);
  const onTaskCompletedRef = useRef(onTaskCompleted);
  const showToastRef = useRef(showToast);

  const setActiveTaskId = useCallback((id: string | null) => {
    activeTaskIdRef.current = id;
    selectTask(id);
  }, []);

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
    account.current = accountKey;
    setTasks([]);
    setActiveTaskId(null);
    const bridge = window.clipopoBridge;
    if (!bridge || !accountKey) return;

    let cancelled = false;
    let updated = false;
    let lastSyncError: string | undefined;
    function reportSyncError(reason: string) {
      if (reason !== lastSyncError) showToastRef.current(`采集任务同步失败，${reason}`);
      lastSyncError = reason;
    }

    void bridge
      .listClipTasks()
      .then((res) => {
        if (cancelled || updated) return;
        if (res.ok) setTasks(res.value);
        else reportSyncError(res.error.message);
      })
      .catch((reason: unknown) => {
        if (!cancelled && !updated) reportSyncError(toErrorMessage(reason));
      });

    const unsub = bridge.onClipQueueUpdate((event) => {
      if (cancelled) {
        return;
      }
      updated = true;
      setTasks(event.tasks);
      if (event.syncError) reportSyncError(event.syncError);
      else lastSyncError = undefined;

      if (event.completed) {
        const shouldSelect = activeTaskIdRef.current === event.completed.taskId;
        if (shouldSelect) {
          setActiveTaskId(null);
        }
        onTaskCompletedRef.current(event.completed, shouldSelect);
      } else if (event.failed) {
        showToastRef.current(`采集失败：「${event.failed.title}」`);
      }
    });

    return () => {
      cancelled = true;
      account.current = null;
      unsub();
    };
  }, [accountKey, setActiveTaskId]);

  const enqueueClips = useCallback(
    async (input: ClipEnqueueInput): Promise<ClipEnqueueResult> => {
      if (!accountKey || accountKey !== account.current)
        throw new Error('账号已切换，请重新提交。');
      const res = await requireBridge().enqueueClips(input);
      if (accountKey !== account.current) throw new Error('账号已切换，请重新提交。');
      if (!res.ok) throw new Error(res.error.message);
      const { enqueued, skippedDuplicates } = res.value;
      if (enqueued.length) {
        const note = skippedDuplicates > 0 ? `，已合并 ${skippedDuplicates} 条重复链接` : '';
        showToast(`已加入后台采集队列（${enqueued.length} 篇${note}）`);
        if (!hasActiveDocRef.current && activeTaskIdRef.current === null && enqueued[0]) {
          setActiveTaskId(enqueued[0].id);
        }
      } else if (skippedDuplicates > 0) {
        showToast('链接已在采集队列中，无需重复添加');
      }
      return res.value;
    },
    [accountKey, showToast, setActiveTaskId],
  );

  const reparseArticleDoc = useCallback<ClipQueueState['reparseArticleDoc']>(
    async (input, inspect) =>
      runGuarded(
        async () => {
          if (!accountKey || accountKey !== account.current) return false;
          const bridge = requireBridge();
          const res = await bridge.reparseArticleDoc(input);
          if (accountKey !== account.current) return false;
          if (!res.ok) {
            showToast(res.error.message);
            return false;
          }
          if (!res.value) {
            showToast('该文档已在重新解析队列中');
            return true;
          }
          if (res.value.stage === 'waiting_user') {
            inspect(res.value.id);
            return true;
          }
          if (input.mode === 'repair_media') {
            showToast('已加入后台队列，正在补抓缺失图片');
          } else {
            showToast(
              input.targetMode === 'copy'
                ? '已加入后台重新采集队列，完成后将另存为新副本'
                : '已加入后台重新采集队列，完成后将更新当前文档',
            );
          }
          return true;
        },
        showToast,
        false,
      ),
    [accountKey, showToast],
  );

  const verifyClipTask = useCallback(
    (input: VerifyTask) =>
      runGuarded(
        async () => {
          const res = await requireBridge().verifyClipTask(input);
          if (!res.ok && accountKey === account.current) showToast(res.error.message);
        },
        showToast,
        undefined,
      ),
    [accountKey, showToast],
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
    [showToast, setActiveTaskId],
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
            if (activeTaskIdRef.current === taskId) setActiveTaskId(res.value.id);
            showToast('已重新加入采集队列');
          }
        },
        showToast,
        undefined,
      ),
    [showToast, setActiveTaskId],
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
    [showToast, setActiveTaskId],
  );

  const activeTask = activeTaskId ? (tasks.find((t) => t.id === activeTaskId) ?? null) : null;

  return {
    tasks,
    activeTaskId,
    activeTask,
    setActiveTaskId,
    enqueueClips,
    reparseArticleDoc,
    verifyClipTask,
    cancelClipTask,
    retryClipTask,
    dismissClipTask,
  };
}
