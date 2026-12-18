import { useEditor, type Editor, type JSONContent } from '@tiptap/react';
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  filterSlashCommands,
  type SlashCommandItem,
  type SlashMenuState,
} from '../components/editor/EditorSlashMenu.js';
import { createEditorExtensions } from '../components/editor/extensions.js';
import { insertUploadedImages } from '../components/editor/image-upload.js';
import { tryHandleMarkdownPaste } from '../components/editor/markdown-paste.js';
import {
  parseSafeMarkdownDoc,
  setSafeMarkdownContent,
} from '../components/editor/sanitize-doc-json.js';
import {
  INITIAL_SLASH_STATE,
  detectSlashMenu,
  extractImageFiles,
  handleSlashMenuKeyDown,
} from '../components/editor/slash-menu-helpers.js';

export type EditorSaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export interface UseMarkdownDocumentEditorParams {
  readonly docId: string | null;
  readonly docTitle: string;
  readonly docContentMd: string;
  readonly editable: boolean;
  readonly sourceView: boolean;
  readonly onSave: (docId: string, title: string, contentMd: string) => Promise<boolean>;
  readonly onPickImages: () => void;
  readonly onError?: (message: string) => void;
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
  readonly syncSourceToEditor: (contentMd: string) => void;
  readonly getLiveMarkdown: () => string;
  readonly flushSave: () => Promise<boolean>;
  readonly executeSlashCommand: (item: SlashCommandItem) => void;
}

export function useMarkdownDocumentEditor(
  params: UseMarkdownDocumentEditorParams,
): UseMarkdownDocumentEditorResult {
  const {
    docId,
    docTitle,
    docContentMd,
    editable,
    sourceView,
    onSave,
    onPickImages,
    onError,
    flushRef,
  } = params;

  const [draftTitle, setDraftTitleState] = useState(docTitle);
  const [draftContent, setDraftContent] = useState(docContentMd);
  const [saveStatus, setSaveStatus] = useState<EditorSaveStatus>('idle');
  const [slashState, setSlashState] = useState<SlashMenuState>(INITIAL_SLASH_STATE);

  const editorRef = useRef<Editor | null>(null);
  const loadedDocIdRef = useRef<string | null>(docId);
  const lastSavedRef = useRef({ docId, title: docTitle, contentMd: docContentMd });
  const latestDraftRef = useRef({ docId, title: docTitle, contentMd: docContentMd });
  const dirtyRef = useRef(false);
  const sourceViewRef = useRef(sourceView);
  const prevSourceViewRef = useRef(sourceView);
  const editableRef = useRef(editable);
  const saveTimerRef = useRef<number | null>(null);
  const onSaveRef = useRef(onSave);
  const onPickImagesRef = useRef(onPickImages);
  const onErrorRef = useRef(onError);
  const slashStateRef = useRef(slashState);

  sourceViewRef.current = sourceView;
  editableRef.current = editable;
  onSaveRef.current = onSave;
  onPickImagesRef.current = onPickImages;
  onErrorRef.current = onError;
  slashStateRef.current = slashState;

  const extensions = useMemo(() => createEditorExtensions(), []);
  const initialContentRef = useRef<JSONContent | null>(null);
  if (!initialContentRef.current) {
    initialContentRef.current = parseSafeMarkdownDoc(docContentMd, extensions);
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

  const flushSave = useCallback(async (): Promise<boolean> => {
    clearScheduledSave();
    const targetDocId = latestDraftRef.current.docId;
    if (!targetDocId || !dirtyRef.current) {
      return true;
    }
    const titleToSave =
      latestDraftRef.current.title.trim() || lastSavedRef.current.title || '无标题';
    const contentToSave = latestDraftRef.current.contentMd;
    if (
      lastSavedRef.current.docId === targetDocId &&
      lastSavedRef.current.title === titleToSave &&
      lastSavedRef.current.contentMd === contentToSave
    ) {
      dirtyRef.current = false;
      setSaveStatus('saved');
      return true;
    }

    setSaveStatus('saving');
    const ok = await onSaveRef.current(targetDocId, titleToSave, contentToSave);
    if (ok) {
      lastSavedRef.current = { docId: targetDocId, title: titleToSave, contentMd: contentToSave };
      if (
        latestDraftRef.current.docId === targetDocId &&
        latestDraftRef.current.contentMd === contentToSave
      ) {
        dirtyRef.current = false;
        setSaveStatus('saved');
      }
      return true;
    }
    setSaveStatus('error');
    return false;
  }, [clearScheduledSave]);

  const scheduleAutoSave = useCallback(() => {
    clearScheduledSave();
    if (typeof window === 'undefined' || !editableRef.current || !latestDraftRef.current.docId) {
      return;
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushSave();
    }, 1500);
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
      editable,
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
        if (!editableRef.current || sourceViewRef.current) {
          return;
        }
        const md = ed.getMarkdown();
        latestDraftRef.current = { ...latestDraftRef.current, contentMd: md };
        setDraftContent(md);
        dirtyRef.current = true;
        setSaveStatus('dirty');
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
    if (!editor || editor.isDestroyed) {
      return;
    }
    if (editor.isEditable !== editable) {
      editor.setEditable(editable, false);
      if (editor.view && typeof editor.view.dispatch === 'function') {
        editor.view.dispatch(editor.state.tr.setMeta('clipopo:editable', editable));
      }
    }
    if (!editable) {
      setSlashState(INITIAL_SLASH_STATE);
    }
  }, [editor, editable]);

  useEffect(() => {
    const wasSourceView = prevSourceViewRef.current;
    prevSourceViewRef.current = sourceView;
    if (wasSourceView && !sourceView && editor && !editor.isDestroyed) {
      setSafeMarkdownContent(editor, latestDraftRef.current.contentMd);
    }
  }, [editor, sourceView]);

  useEffect(() => {
    const docChanged = loadedDocIdRef.current !== docId;
    const isRemoteUpdate =
      !editable &&
      !dirtyRef.current &&
      (lastSavedRef.current.contentMd !== docContentMd || lastSavedRef.current.title !== docTitle);

    if (!docChanged && !isRemoteUpdate) {
      return;
    }

    clearScheduledSave();
    loadedDocIdRef.current = docId;
    dirtyRef.current = false;
    lastSavedRef.current = { docId, title: docTitle, contentMd: docContentMd };
    latestDraftRef.current = { docId, title: docTitle, contentMd: docContentMd };
    setDraftTitleState(docTitle);
    setDraftContent(docContentMd);
    setSaveStatus('idle');
    setSlashState(INITIAL_SLASH_STATE);

    if (editor && !editor.isDestroyed) {
      setSafeMarkdownContent(editor, docContentMd);
    }
  }, [clearScheduledSave, docContentMd, docId, docTitle, editor, editable]);

  useEffect(() => {
    if (!editable || typeof window === 'undefined') {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void flushSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editable, flushSave]);

  useEffect(() => () => clearScheduledSave(), [clearScheduledSave]);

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

  const setDraftTitle = useCallback(
    (title: string) => {
      setDraftTitleState(title);
      latestDraftRef.current = { ...latestDraftRef.current, title };
      dirtyRef.current = true;
      setSaveStatus('dirty');
      scheduleAutoSave();
    },
    [scheduleAutoSave],
  );

  const setDraftContentFromSource = useCallback(
    (contentMd: string) => {
      setDraftContent(contentMd);
      latestDraftRef.current = { ...latestDraftRef.current, contentMd };
      dirtyRef.current = true;
      setSaveStatus('dirty');
      scheduleAutoSave();
    },
    [scheduleAutoSave],
  );

  const syncSourceToEditor = useCallback(
    (contentMd: string) => {
      if (editor && !editor.isDestroyed) {
        setSafeMarkdownContent(editor, contentMd);
      }
    },
    [editor],
  );

  const getLiveMarkdown = useCallback((): string => {
    if (sourceViewRef.current) {
      return latestDraftRef.current.contentMd;
    }
    if (editor && !editor.isDestroyed) {
      return editor.getMarkdown();
    }
    return latestDraftRef.current.contentMd;
  }, [editor]);

  return {
    editor,
    draftTitle,
    draftContent,
    saveStatus,
    slashState,
    slashItems,
    setDraftTitle,
    setDraftContentFromSource,
    syncSourceToEditor,
    getLiveMarkdown,
    flushSave,
    executeSlashCommand,
  };
}
