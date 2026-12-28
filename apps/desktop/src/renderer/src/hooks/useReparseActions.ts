import type { ClipTraceRecord, VideoNoteStyle } from '@clipopo/shared';
import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import type {
  ArticleReparseMode,
  ClipTaskDto,
  DesktopDocDto,
  ReparseTargetMode,
  VideoJobDto,
  VideoReparseMode,
} from '../../../shared/ipc.js';
import {
  canReparseDoc,
  findActiveReparseForDoc,
  type ActiveReparseStatus,
} from '../utils/reparse.js';

export interface ReparseDialogTarget {
  readonly doc: DesktopDocDto;
  readonly trace: ClipTraceRecord | null;
  readonly articleMode?: ArticleReparseMode;
  readonly videoMode?: VideoReparseMode;
}

export interface UseReparseActionsParams {
  readonly activeDoc: DesktopDocDto | null;
  readonly editMode: boolean;
  readonly flushEditRef: RefObject<(() => Promise<boolean>) | null>;
  readonly setEditMode: (value: boolean) => void;
  readonly clipTasks: readonly ClipTaskDto[];
  readonly videoJobs: readonly VideoJobDto[];
  readonly reparseArticleDoc: (input: {
    readonly docId: string;
    readonly mode: ArticleReparseMode;
    readonly targetMode: ReparseTargetMode;
  }) => Promise<boolean>;
  readonly regenerateVideoNote: (input: {
    readonly docId: string;
    readonly noteStyle?: VideoNoteStyle;
    readonly reparseMode?: VideoReparseMode;
    readonly targetMode?: ReparseTargetMode;
  }) => Promise<boolean>;
  readonly cancelClipTask: (taskId: string) => Promise<void>;
  readonly cancelVideoJob: (jobId: string) => Promise<void>;
  readonly onInspectClipTask: (taskId: string) => void;
  readonly onInspectVideoJob: (jobId: string) => void;
  readonly showToast: (msg: string) => void;
}

export interface ReparseActionsState {
  readonly modalTarget: ReparseDialogTarget | null;
  readonly defaultNoteStyle: VideoNoteStyle;
  readonly activeDocReparse: ActiveReparseStatus | null;
  readonly openReparseForDoc: (
    doc: DesktopDocDto,
    preset?: {
      readonly articleMode?: ArticleReparseMode;
      readonly videoMode?: VideoReparseMode;
    },
  ) => void;
  readonly openReparseById: (docId: string) => void;
  readonly closeModal: () => void;
  readonly openSourceBrowser: (url: string) => void;
  readonly submitArticleReparse: (input: {
    readonly docId: string;
    readonly mode: ArticleReparseMode;
    readonly targetMode: ReparseTargetMode;
  }) => Promise<boolean>;
  readonly submitVideoReparse: (input: {
    readonly docId: string;
    readonly reparseMode: VideoReparseMode;
    readonly targetMode: ReparseTargetMode;
    readonly noteStyle: VideoNoteStyle;
  }) => Promise<boolean>;
  readonly quickRepairArticleMedia: (docId: string) => void;
  readonly inspectActiveReparse: (status: ActiveReparseStatus) => void;
  readonly cancelActiveReparse: (status: ActiveReparseStatus) => void;
}

export function useReparseActions(params: UseReparseActionsParams): ReparseActionsState {
  const {
    activeDoc,
    editMode,
    flushEditRef,
    setEditMode,
    clipTasks,
    videoJobs,
    reparseArticleDoc,
    regenerateVideoNote,
    cancelClipTask,
    cancelVideoJob,
    onInspectClipTask,
    onInspectVideoJob,
    showToast,
  } = params;

  const [modalTarget, setModalTarget] = useState<ReparseDialogTarget | null>(null);
  const [defaultNoteStyle, setDefaultNoteStyle] = useState<VideoNoteStyle>('concise');

  const activeDocReparse = useMemo(
    () => findActiveReparseForDoc(activeDoc?.id, clipTasks, videoJobs),
    [activeDoc?.id, clipTasks, videoJobs],
  );

  useEffect(() => {
    if (!modalTarget || modalTarget.doc.kind !== 'video_note') return undefined;
    let cancelled = false;
    void window.clipopoBridge
      ?.getVideoSettings()
      .then((res) => {
        if (!cancelled && res.ok) {
          setDefaultNoteStyle(res.value.settings.noteStyle);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [modalTarget]);

  const loadTraceAndOpen = useCallback(
    (
      doc: DesktopDocDto,
      preset?: {
        readonly articleMode?: ArticleReparseMode;
        readonly videoMode?: VideoReparseMode;
      },
    ): void => {
      if (!canReparseDoc(doc)) {
        showToast('该文档不支持重新解析');
        return;
      }
      setModalTarget({
        doc,
        trace: null,
        articleMode: preset?.articleMode,
        videoMode: preset?.videoMode,
      });
      void window.clipopoBridge
        ?.getDiagnosticTrace?.({ documentId: doc.id })
        .then((res) => {
          if (!res.ok || !res.value) return;
          setModalTarget((current) =>
            current && current.doc.id === doc.id ? { ...current, trace: res.value } : current,
          );
        })
        .catch(() => undefined);
    },
    [showToast],
  );

  const openReparseById = useCallback(
    (docId: string): void => {
      if (activeDoc && activeDoc.id === docId) {
        loadTraceAndOpen(activeDoc);
        return;
      }
      const bridge = window.clipopoBridge;
      if (!bridge) return;
      void bridge
        .getDoc(docId)
        .then((res) => {
          if (!res.ok) {
            showToast(res.error.message);
            return;
          }
          if (!res.value) {
            showToast('文档不存在或已被删除');
            return;
          }
          loadTraceAndOpen(res.value);
        })
        .catch(() => showToast('加载文档信息失败'));
    },
    [activeDoc, loadTraceAndOpen, showToast],
  );

  const openSourceBrowser = useCallback(
    (rawUrl: string): void => {
      const target = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
      void window.clipopoBridge?.openBrowserWindow({ url: target }).then((res) => {
        if (res && !res.ok) showToast(res.error.message);
      });
    },
    [showToast],
  );

  const guardInPlaceEditConflict = useCallback(
    async (docId: string, willModifyInPlace: boolean): Promise<boolean> => {
      if (!willModifyInPlace || !editMode || activeDoc?.id !== docId) {
        return true;
      }
      if (flushEditRef.current) {
        const saved = await flushEditRef.current();
        if (!saved) {
          showToast('当前文档保存失败，请先重试保存后再重新解析');
          return false;
        }
      }
      setEditMode(false);
      return true;
    },
    [activeDoc?.id, editMode, flushEditRef, setEditMode, showToast],
  );

  const submitArticleReparse = useCallback(
    async (input: {
      readonly docId: string;
      readonly mode: ArticleReparseMode;
      readonly targetMode: ReparseTargetMode;
    }): Promise<boolean> => {
      const inPlace = input.mode === 'repair_media' || input.targetMode === 'overwrite';
      if (!(await guardInPlaceEditConflict(input.docId, inPlace))) {
        return false;
      }
      return reparseArticleDoc(input);
    },
    [guardInPlaceEditConflict, reparseArticleDoc],
  );

  const submitVideoReparse = useCallback(
    async (input: {
      readonly docId: string;
      readonly reparseMode: VideoReparseMode;
      readonly targetMode: ReparseTargetMode;
      readonly noteStyle: VideoNoteStyle;
    }): Promise<boolean> => {
      const inPlace = input.targetMode === 'overwrite';
      if (!(await guardInPlaceEditConflict(input.docId, inPlace))) {
        return false;
      }
      return regenerateVideoNote(input);
    },
    [guardInPlaceEditConflict, regenerateVideoNote],
  );

  const quickRepairArticleMedia = useCallback(
    (docId: string): void => {
      void submitArticleReparse({ docId, mode: 'repair_media', targetMode: 'overwrite' });
    },
    [submitArticleReparse],
  );

  const inspectActiveReparse = useCallback(
    (status: ActiveReparseStatus): void => {
      if (status.queue === 'clip') onInspectClipTask(status.taskId);
      else onInspectVideoJob(status.taskId);
    },
    [onInspectClipTask, onInspectVideoJob],
  );

  const cancelActiveReparse = useCallback(
    (status: ActiveReparseStatus): void => {
      if (status.queue === 'clip') void cancelClipTask(status.taskId);
      else void cancelVideoJob(status.taskId);
    },
    [cancelClipTask, cancelVideoJob],
  );

  return {
    modalTarget,
    defaultNoteStyle,
    activeDocReparse,
    openReparseForDoc: loadTraceAndOpen,
    openReparseById,
    closeModal: useCallback(() => setModalTarget(null), []),
    openSourceBrowser,
    submitArticleReparse,
    submitVideoReparse,
    quickRepairArticleMedia,
    inspectActiveReparse,
    cancelActiveReparse,
  };
}
