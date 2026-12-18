import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useEditor, useEditorState, type Editor, type JSONContent } from '@tiptap/react';
import {
  docJsonToMarkdown,
  extractHeadingsFromDocJson,
  markdownToDocJson,
  type MarkdownHeading,
} from '../markdown-codec/index.js';
import {
  filterSlashCommands,
  type SlashCommandItem,
  type SlashMenuState,
} from '../components/editor/EditorSlashMenu.js';
import { createEditorExtensions } from '../components/editor/extensions.js';
import { insertUploadedImages } from '../components/editor/image-upload.js';
import { tryHandleMarkdownPaste } from '../components/editor/markdown-paste.js';
import {
  INITIAL_SLASH_STATE,
  detectSlashMenu,
  extractImageFiles,
  handleSlashMenuKeyDown,
} from '../components/editor/slash-menu-helpers.js';

export type EditorSaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export interface UseMarkdownDocumentEditorParams {
  /** 仅编辑态挂载本 hook；挂载期间视为同一编辑会话（docId 不变）。 */
  readonly docId: string;
  readonly docTitle: string;
  readonly docContentMd: string;
  readonly sourceView: boolean;
  readonly onSave: (docId: string, title: string, contentMd: string) => Promise<boolean>;
  readonly onPickImages: () => void;
  readonly onError?: (message: string) => void;
  readonly onHeadingsChange?: (headings: readonly MarkdownHeading[]) => void;
  readonly flushRef?: RefObject<(() => Promise<boolean>) | null>;
}

export interface UseMarkdownDocumentEditorResult {
  readonly editor: Editor | null;
  readonly draftTitle: string;
  readonly draftContent: string;
  readonly saveStatus: EditorSaveStatus;
  readonly slashState: SlashMenuState;
  readonly slashItems: readonly SlashCommandItem[];
  readonly setDraftTitle: (title: string) => void;
  readonly setDraftContentFromSource: (contentMd: string) => void;
  readonly syncEditorFromSource: () => void;
  readonly getLiveMarkdown: () => string;
  readonly flushSave: () => Promise<boolean>;
  readonly executeSlashCommand: (item: SlashCommandItem) => void;
}

const AUTOSAVE_DELAY_MS = 1500;

/**
 * 编辑态文档编辑器 hook（读写解耦后仅编辑态挂载）：
 * - 编辑器恒 `editable = true`，杜绝 setEditable 双态同步泥潭；
 * - onUpdate 只做 O(1) 判脏与 slash 检测，不做按键级 Markdown 序列化；
 * - 序列化只发生在保存/源码切换等边界（markdown-codec，remark 底座）；
 * - flushSave 经单文档 Promise 链串行化，保存期间的新编辑由 editGen 守护不丢。
 */
export function useMarkdownDocumentEditor(
  params: UseMarkdownDocumentEditorParams,
): UseMarkdownDocumentEditorResult {
  const {
    docId,
    docTitle,
    docContentMd,
    sourceView,
    onSave,
    onPickImages,
    onError,
    onHeadingsChange,
    flushRef,
  } = params;

  const [draftTitle, setDraftTitleState] = useState(docTitle);
  const [draftContent, setDraftContent] = useState(docContentMd);
  const [saveStatus, setSaveStatus] = useState<EditorSaveStatus>('idle');
  const [slashState, setSlashState] = useState<SlashMenuState>(INITIAL_SLASH_STATE);

  const editorRef = useRef<Editor | null>(null);
  const baselineRef = useRef({ title: docTitle, contentMd: docContentMd });
  const dirtyRef = useRef(false);
  const editGenRef = useRef(0);
  const sourceViewRef = useRef(sourceView);
  const sourceDirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const saveChainRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const onSaveRef = useRef(onSave);
  const onPickImagesRef = useRef(onPickImages);
  const onErrorRef = useRef(onError);
  const slashStateRef = useRef(slashState);
  const onHeadingsChangeRef = useRef(onHeadingsChange);
  const draftTitleRef = useRef(docTitle);
  const draftContentRef = useRef(docContentMd);
  const wasSourceViewRef = useRef(sourceView);

  onSaveRef.current = onSave;
  onPickImagesRef.current = onPickImages;
  onErrorRef.current = onError;
  slashStateRef.current = slashState;
  onHeadingsChangeRef.current = onHeadingsChange;
  sourceViewRef.current = sourceView;
  draftTitleRef.current = draftTitle;
  draftContentRef.current = draftContent;

  const extensions = useMemo(() => createEditorExtensions(), []);
  const initialContentRef = useRef<JSONContent | null>(null);
  if (!initialContentRef.current) {
    // DocNode 的 readonly content 与 JSONContent 可变数组仅在类型层不兼容，Tiptap 运行时只读。
    initialContentRef.current = markdownToDocJson(docContentMd) as unknown as JSONContent;
  }
  const slashItems = useMemo(() => filterSlashCommands(slashState.query), [slashState.query]);
  const slashItemsRef = useRef(slashItems);
  slashItemsRef.current = slashItems;

  const clearScheduledSave = useCallback(() => {
    if (saveTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const serializeEditor = useCallback((): string => {
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed) {
      return baselineRef.current.contentMd;
    }
    return docJsonToMarkdown(ed.getJSON());
  }, []);

  const runFlushOnce = useCallback(async (): Promise<boolean> => {
    const md =
      sourceViewRef.current && sourceDirtyRef.current ? draftContentRef.current : serializeEditor();
    const titleToSave = draftTitleRef.current.trim() || baselineRef.current.title || '无标题';
    if (titleToSave === baselineRef.current.title && md === baselineRef.current.contentMd) {
      dirtyRef.current = false;
      sourceDirtyRef.current = false;
      setSaveStatus('saved');
      return true;
    }

    setSaveStatus('saving');
    const genBefore = editGenRef.current;
    const ok = await onSaveRef.current(docId, titleToSave, md);
    if (ok) {
      baselineRef.current = { title: titleToSave, contentMd: md };
      if (editGenRef.current === genBefore) {
        dirtyRef.current = false;
        sourceDirtyRef.current = false;
      }
      setSaveStatus('saved');
      return true;
    }
    setSaveStatus('error');
    return false;
  }, [docId, serializeEditor]);

  const flushSave = useCallback((): Promise<boolean> => {
    clearScheduledSave();
    const next = saveChainRef.current.then(runFlushOnce).catch(() => false);
    saveChainRef.current = next;
    return next;
  }, [clearScheduledSave, runFlushOnce]);

  const scheduleAutoSave = useCallback(() => {
    clearScheduledSave();
    if (typeof window === 'undefined') {
      return;
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushSave();
    }, AUTOSAVE_DELAY_MS);
  }, [clearScheduledSave, flushSave]);

  const executeSlashCommand = useCallback((item: SlashCommandItem) => {
    const ed = editorRef.current;
    const range = slashStateRef.current.range;
    if (!ed || !range) {
      return;
    }
    setSlashState(INITIAL_SLASH_STATE);
    item.run({
      editor: ed,
      range,
      onPickImages: () => onPickImagesRef.current(),
    });
  }, []);

  const editor = useEditor(
    {
      extensions,
      content: initialContentRef.current,
      editable: true,
      immediatelyRender: typeof document !== 'undefined',
      editorProps: {
        handlePaste: (_view, event) => {
          const ed = editorRef.current;
          if (!ed || !ed.isEditable) {
            return false;
          }
          const files = extractImageFiles(event.clipboardData?.files);
          if (files.length === 0) {
            return tryHandleMarkdownPaste(ed, event);
          }
          event.preventDefault();
          void insertUploadedImages(ed, files, (msg) => onErrorRef.current?.(msg));
          return true;
        },
        handleDrop: (view, event, _slice, moved) => {
          if (moved) {
            return false;
          }
          const ed = editorRef.current;
          if (!ed || !ed.isEditable) {
            return false;
          }
          const files = extractImageFiles(event.dataTransfer?.files);
          if (files.length === 0) {
            return false;
          }
          event.preventDefault();
          const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
          void insertUploadedImages(ed, files, (msg) => onErrorRef.current?.(msg), coords?.pos);
          return true;
        },
        handleKeyDown: (_view, event) =>
          handleSlashMenuKeyDown({
            event,
            slashState: slashStateRef.current,
            items: slashItemsRef.current,
            setSlashState,
            onExecute: executeSlashCommand,
          }),
      },
      onUpdate: ({ editor: ed }) => {
        editGenRef.current += 1;
        dirtyRef.current = true;
        if (sourceViewRef.current) {
          return;
        }
        setSaveStatus((prev) => (prev === 'dirty' ? prev : 'dirty'));
        setSlashState(detectSlashMenu(ed));
        scheduleAutoSave();
      },
      onSelectionUpdate: ({ editor: ed }) => {
        setSlashState(detectSlashMenu(ed));
      },
    },
    [extensions],
  );

  editorRef.current = editor;

  useEffect(() => {
    if (!flushRef) {
      return undefined;
    }
    flushRef.current = flushSave;
    return () => {
      if (flushRef.current === flushSave) {
        flushRef.current = null;
      }
    };
  }, [flushRef, flushSave]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void flushSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [flushSave]);

  useEffect(() => () => clearScheduledSave(), [clearScheduledSave]);

  const setDraftTitle = useCallback(
    (title: string) => {
      setDraftTitleState(title);
      editGenRef.current += 1;
      dirtyRef.current = true;
      setSaveStatus((prev) => (prev === 'dirty' ? prev : 'dirty'));
      scheduleAutoSave();
    },
    [scheduleAutoSave],
  );

  const setDraftContentFromSource = useCallback(
    (contentMd: string) => {
      setDraftContent(contentMd);
      editGenRef.current += 1;
      dirtyRef.current = true;
      sourceDirtyRef.current = true;
      setSaveStatus((prev) => (prev === 'dirty' ? prev : 'dirty'));
      scheduleAutoSave();
    },
    [scheduleAutoSave],
  );

  /** 源码改动过后把源码回写编辑器；未改动则保持编辑器（含 Undo 历史）不动。 */
  const syncEditorFromSource = useCallback(() => {
    if (!sourceDirtyRef.current) {
      return;
    }
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed) {
      return;
    }
    ed.commands.setContent(markdownToDocJson(draftContentRef.current) as unknown as JSONContent, {
      emitUpdate: false,
    });
    sourceDirtyRef.current = false;
  }, []);

  const getLiveMarkdown = useCallback((): string => {
    if (sourceViewRef.current) {
      return draftContent;
    }
    return serializeEditor();
  }, [draftContent, serializeEditor]);

  // 源码视图切换：进入时把编辑器内容序列化进源码草稿；退出时仅在源码被
  // 改动过后回写编辑器。编辑器全程保持挂载，仅由外层 CSS 隐藏。
  useEffect(() => {
    const was = wasSourceViewRef.current;
    wasSourceViewRef.current = sourceView;
    if (sourceView && !was) {
      setDraftContent(serializeEditor());
      sourceDirtyRef.current = false;
      return;
    }
    if (!sourceView && was) {
      syncEditorFromSource();
    }
  }, [serializeEditor, sourceView, syncEditorFromSource]);

  // 目录订阅：从编辑器文档派生 H1–H3（useEditorState 深比较，无变化不通知）。
  const headings = useEditorState({
    editor,
    selector: (ctx) => {
      if (!ctx.editor || ctx.editor.isDestroyed) {
        return [];
      }
      return extractHeadingsFromDocJson(ctx.editor.getJSON());
    },
  });

  useEffect(() => {
    onHeadingsChangeRef.current?.(headings ?? []);
  }, [headings]);

  return {
    editor,
    draftTitle,
    draftContent,
    saveStatus,
    slashState,
    slashItems,
    setDraftTitle,
    setDraftContentFromSource,
    syncEditorFromSource,
    getLiveMarkdown,
    flushSave,
    executeSlashCommand,
  };
}
