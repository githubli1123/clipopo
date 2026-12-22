import type { SyncPolicy } from '@clipopo/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { VideoJobDto } from '../../../shared/ipc.js';
import { requireBridge, runGuarded } from './clipopoAppActions.js';

export interface UseVideoQueueOptions {
  readonly hasActiveDoc: boolean;
  readonly onJobCompleted: (docId: string, title: string, shouldSelect: boolean) => void;
  readonly showToast: (msg: string) => void;
}

export interface VideoQueueState {
  readonly jobs: VideoJobDto[];
  readonly pickAndImportLocalVideos: (syncPolicy: SyncPolicy) => Promise<boolean>;
  readonly cancelVideoJob: (jobId: string) => Promise<void>;
  readonly retryVideoJob: (jobId: string) => Promise<void>;
  readonly dismissVideoJob: (jobId: string) => Promise<void>;
}

export function useVideoQueue(options: UseVideoQueueOptions): VideoQueueState {
  const { hasActiveDoc, onJobCompleted, showToast } = options;
  const [jobs, setJobs] = useState<VideoJobDto[]>([]);

  const hasActiveDocRef = useRef(hasActiveDoc);
  const onJobCompletedRef = useRef(onJobCompleted);
  const showToastRef = useRef(showToast);

  useEffect(() => {
    hasActiveDocRef.current = hasActiveDoc;
  }, [hasActiveDoc]);

  useEffect(() => {
    onJobCompletedRef.current = onJobCompleted;
  }, [onJobCompleted]);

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
      .listVideoJobs()
      .then((res) => {
        if (!cancelled && res.ok) {
          setJobs(res.value);
        }
      })
      .catch(() => undefined);

    const unsub = bridge.onVideoQueueUpdate((event) => {
      if (cancelled) {
        return;
      }
      setJobs(event.jobs);
      if (event.completed) {
        onJobCompletedRef.current(
          event.completed.docId,
          event.completed.title,
          !hasActiveDocRef.current,
        );
      } else if (event.failed) {
        showToastRef.current(`视频导入失败：「${event.failed.title}」`);
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  const pickAndImportLocalVideos = useCallback(
    async (syncPolicy: SyncPolicy): Promise<boolean> =>
      runGuarded(
        async () => {
          const bridge = requireBridge();
          const picked = await bridge.pickLocalVideoFiles();
          if (!picked.ok) {
            showToast(picked.error.message);
            return false;
          }
          if (picked.value.canceled || picked.value.filePaths.length === 0) {
            return false;
          }
          const res = await bridge.enqueueLocalVideos({
            filePaths: picked.value.filePaths,
            syncPolicy,
          });
          if (!res.ok) {
            showToast(res.error.message);
            return false;
          }
          const { enqueued, skippedDuplicates } = res.value;
          const dupNote =
            skippedDuplicates > 0 ? `，跳过 ${String(skippedDuplicates)} 个重复项` : '';
          showToast(
            enqueued.length === 1
              ? `已加入视频导入队列${dupNote}`
              : `已加入视频导入队列（${String(enqueued.length)} 个${dupNote}）`,
          );
          return true;
        },
        showToast,
        false,
      ),
    [showToast],
  );

  const cancelVideoJob = useCallback(
    (jobId: string) =>
      runGuarded(
        async () => {
          const res = await requireBridge().cancelVideoJob(jobId);
          if (!res.ok) {
            showToast(res.error.message);
            return;
          }
          showToast('已取消视频任务');
        },
        showToast,
        undefined,
      ),
    [showToast],
  );

  const retryVideoJob = useCallback(
    (jobId: string) =>
      runGuarded(
        async () => {
          const res = await requireBridge().retryVideoJob(jobId);
          if (!res.ok) {
            showToast(res.error.message);
          }
        },
        showToast,
        undefined,
      ),
    [showToast],
  );

  const dismissVideoJob = useCallback(
    (jobId: string) =>
      runGuarded(
        async () => {
          const res = await requireBridge().dismissVideoJob(jobId);
          if (!res.ok) {
            showToast(res.error.message);
          }
        },
        showToast,
        undefined,
      ),
    [showToast],
  );

  return {
    jobs,
    pickAndImportLocalVideos,
    cancelVideoJob,
    retryVideoJob,
    dismissVideoJob,
  };
}
