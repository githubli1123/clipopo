import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ClipEnqueueResult,
  DesktopDocDto,
  VideoJobDto,
  VideoRegenerateNoteInput,
} from '../../../shared/ipc.js';
import { requireBridge, runGuarded } from './clipopoAppActions.js';

export interface UseVideoQueueOptions {
  readonly hasActiveDoc: boolean;
  readonly onJobCompleted: (
    docId: string,
    title: string,
    shouldSelect: boolean,
    warning?: string,
  ) => void;
  readonly showToast: (msg: string) => void;
}

export interface VideoQueueState {
  readonly jobs: VideoJobDto[];
  readonly activeJobId: string | null;
  readonly activeJob: VideoJobDto | null;
  readonly setActiveJobId: (id: string | null) => void;
  readonly pickAndImportLocalVideos: () => Promise<boolean>;
  readonly enqueueVideoUrls: (urls: string[]) => Promise<ClipEnqueueResult['duplicates'] | null>;
  readonly archiveVideoMedia: (docId: string, mediaId: string) => Promise<boolean>;
  readonly releaseVideoMedia: (docId: string, mediaId: string) => Promise<DesktopDocDto | null>;
  readonly attachLocalVideoMedia: (docId: string, mediaId: string) => Promise<DesktopDocDto | null>;
  readonly regenerateVideoNote: (input: VideoRegenerateNoteInput) => Promise<boolean>;
  readonly cancelVideoJob: (jobId: string) => Promise<void>;
  readonly retryVideoJob: (jobId: string) => Promise<void>;
  readonly dismissVideoJob: (jobId: string) => Promise<void>;
}

export function useVideoQueue(options: UseVideoQueueOptions): VideoQueueState {
  const { hasActiveDoc, onJobCompleted, showToast } = options;
  const [jobs, setJobs] = useState<VideoJobDto[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);

  const activeJobIdRef = useRef<string | null>(null);
  const hasActiveDocRef = useRef(hasActiveDoc);
  const onJobCompletedRef = useRef(onJobCompleted);
  const showToastRef = useRef(showToast);

  useEffect(() => {
    activeJobIdRef.current = activeJobId;
  }, [activeJobId]);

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
        const wasViewingThisJob = activeJobIdRef.current === event.completed.jobId;
        if (wasViewingThisJob) {
          setActiveJobId(null);
        }
        const shouldSelect = wasViewingThisJob || !hasActiveDocRef.current;
        onJobCompletedRef.current(
          event.completed.docId,
          event.completed.title,
          shouldSelect,
          event.completed.warning,
        );
      } else if (event.failed) {
        showToastRef.current(`视频任务失败：「${event.failed.title}」 ${event.failed.error}`);
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  const pickAndImportLocalVideos = useCallback(
    async (): Promise<boolean> =>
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
          if (!hasActiveDocRef.current && activeJobIdRef.current === null && enqueued[0]) {
            setActiveJobId(enqueued[0].id);
          }
          return true;
        },
        showToast,
        false,
      ),
    [showToast],
  );

  const enqueueVideoUrls = useCallback(
    async (urls: string[]): Promise<ClipEnqueueResult['duplicates'] | null> =>
      runGuarded(
        async () => {
          const res = await requireBridge().enqueueVideoUrls({ urls });
          if (!res.ok) {
            showToast(res.error.message);
            return null;
          }
          const { enqueued, skippedDuplicates } = res.value;
          const dupNote =
            skippedDuplicates > 0 ? `，跳过 ${String(skippedDuplicates)} 个重复项` : '';
          if (enqueued.length || skippedDuplicates)
            showToast(
              enqueued.length === 1
                ? `已加入视频笔记队列${dupNote}`
                : `已加入视频笔记队列（${String(enqueued.length)} 个${dupNote}）`,
            );
          if (!hasActiveDocRef.current && activeJobIdRef.current === null && enqueued[0]) {
            setActiveJobId(enqueued[0].id);
          }
          return res.value.duplicates;
        },
        showToast,
        null,
      ),
    [showToast],
  );

  const archiveVideoMedia = useCallback(
    async (docId: string, mediaId: string): Promise<boolean> =>
      runGuarded(
        async () => {
          const res = await requireBridge().archiveVideoMedia({ docId, mediaId });
          if (!res.ok) {
            showToast(res.error.message);
            return false;
          }
          showToast(res.value ? '已加入后台离线保存队列' : '该视频已在下载队列中');
          return true;
        },
        showToast,
        false,
      ),
    [showToast],
  );

  const releaseVideoMedia = useCallback(
    async (docId: string, mediaId: string): Promise<DesktopDocDto | null> =>
      runGuarded(
        async () => {
          const res = await requireBridge().releaseVideoMedia({ docId, mediaId });
          if (!res.ok) {
            showToast(res.error.message);
            return null;
          }
          if (!res.value) return null;
          showToast(res.value.message);
          return res.value.doc;
        },
        showToast,
        null,
      ),
    [showToast],
  );

  const attachLocalVideoMedia = useCallback(
    async (docId: string, mediaId: string): Promise<DesktopDocDto | null> =>
      runGuarded(
        async () => {
          const bridge = requireBridge();
          const picked = await bridge.pickLocalVideoFiles();
          if (!picked.ok) {
            showToast(picked.error.message);
            return null;
          }
          const filePath = picked.value.canceled ? undefined : picked.value.filePaths[0];
          if (!filePath) {
            return null;
          }
          const res = await bridge.attachLocalVideoMedia({ docId, mediaId, filePath });
          if (!res.ok) {
            showToast(res.error.message);
            return null;
          }
          showToast('已关联本地视频，可离线播放');
          return res.value;
        },
        showToast,
        null,
      ),
    [showToast],
  );

  const regenerateVideoNote = useCallback(
    async (input: VideoRegenerateNoteInput): Promise<boolean> =>
      runGuarded(
        async () => {
          const res = await requireBridge().regenerateVideoNote(input);
          if (!res.ok) {
            showToast(res.error.message);
            return false;
          }
          if (!res.value) {
            showToast('该文档正在重新解析中');
            return true;
          }
          const actionLabel =
            input.reparseMode === 'full_reparse' ? '完整重新解析视频' : '用已有字幕整理笔记';
          const targetLabel =
            input.targetMode === 'overwrite' ? '完成后将更新当前文档' : '完成后将另存为新副本';
          showToast(`已加入队列（${actionLabel}），${targetLabel}`);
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
          if (activeJobIdRef.current === jobId) {
            setActiveJobId(null);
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
            return;
          }
          if (activeJobIdRef.current === jobId) {
            setActiveJobId(null);
          }
        },
        showToast,
        undefined,
      ),
    [showToast],
  );

  const activeJob = activeJobId ? (jobs.find((j) => j.id === activeJobId) ?? null) : null;

  return {
    jobs,
    activeJobId,
    activeJob,
    setActiveJobId,
    pickAndImportLocalVideos,
    enqueueVideoUrls,
    archiveVideoMedia,
    releaseVideoMedia,
    attachLocalVideoMedia,
    regenerateVideoNote,
    cancelVideoJob,
    retryVideoJob,
    dismissVideoJob,
  };
}
