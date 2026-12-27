import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { DesktopDocSummaryDto } from '../../../shared/ipc.js';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export function useWorkspaceShortcuts(options: {
  readonly captureOpen: boolean;
  readonly searchOpen: boolean;
  readonly settingsOpen: boolean;
  readonly onToggleSearch: () => void;
  readonly onOpenCapture: () => void;
  readonly onOpenSettings?: () => void;
  readonly onGoBack?: () => void;
  readonly onGoForward?: () => void;
}): void {
  const {
    captureOpen,
    searchOpen,
    settingsOpen,
    onToggleSearch,
    onOpenCapture,
    onOpenSettings,
    onGoBack,
    onGoForward,
  } = options;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.isComposing || event.defaultPrevented) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && !event.shiftKey && !event.altKey && key === 'k') {
        if (captureOpen || settingsOpen) return;
        event.preventDefault();
        onToggleSearch();
        return;
      }
      if (mod && event.shiftKey && !event.altKey && key === 'n') {
        if (settingsOpen || searchOpen) return;
        event.preventDefault();
        onOpenCapture();
        return;
      }
      if (mod && !event.shiftKey && !event.altKey && key === ',') {
        if (captureOpen || searchOpen || settingsOpen || !onOpenSettings) return;
        event.preventDefault();
        onOpenSettings();
        return;
      }
      if (captureOpen || searchOpen || settingsOpen || isEditableTarget(event.target)) return;
      if (
        ((event.metaKey && !event.ctrlKey) || (event.ctrlKey && !event.metaKey)) &&
        !event.shiftKey &&
        !event.altKey
      ) {
        if (event.key === '[' && onGoBack) {
          event.preventDefault();
          onGoBack();
          return;
        }
        if (event.key === ']' && onGoForward) {
          event.preventDefault();
          onGoForward();
          return;
        }
      }
      if (event.altKey && !mod && !event.shiftKey) {
        if (event.key === 'ArrowLeft' && onGoBack) {
          event.preventDefault();
          onGoBack();
        } else if (event.key === 'ArrowRight' && onGoForward) {
          event.preventDefault();
          onGoForward();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    captureOpen,
    searchOpen,
    settingsOpen,
    onToggleSearch,
    onOpenCapture,
    onOpenSettings,
    onGoBack,
    onGoForward,
  ]);
}

export function useEscapeKey(active: boolean, onEscape?: () => void): void {
  useEffect(() => {
    if (!active || !onEscape) return undefined;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        onEscape?.();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, onEscape]);
}

export function useHoverPreviewState(enabled: boolean, blocked: boolean) {
  const showTimerRef = useRef<number | undefined>(undefined);
  const hideTimerRef = useRef<number | undefined>(undefined);
  const [previewOpen, setPreviewOpen] = useState(false);

  const clearTimers = useCallback(() => {
    window.clearTimeout(showTimerRef.current);
    window.clearTimeout(hideTimerRef.current);
  }, []);

  const hideNow = useCallback(() => {
    clearTimers();
    setPreviewOpen(false);
  }, [clearTimers]);

  const scheduleShow = useCallback(() => {
    if (!enabled || blocked) return;
    window.clearTimeout(hideTimerRef.current);
    window.clearTimeout(showTimerRef.current);
    showTimerRef.current = window.setTimeout(() => {
      setPreviewOpen(true);
    }, 400);
  }, [enabled, blocked]);

  const scheduleHide = useCallback(() => {
    window.clearTimeout(showTimerRef.current);
    window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      setPreviewOpen(false);
    }, 150);
  }, []);

  const keepOpen = useCallback(() => {
    window.clearTimeout(hideTimerRef.current);
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  return { previewOpen, hideNow, scheduleShow, scheduleHide, keepOpen };
}

function filterDocsLocally(
  docs: readonly DesktopDocSummaryDto[],
  query: string,
): readonly DesktopDocSummaryDto[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return docs;
  return docs.filter((doc) => {
    const inTitle = doc.title.toLowerCase().includes(needle);
    const inTags = doc.tags.some((t) => t.toLowerCase().includes(needle));
    const inUrl = (doc.sourceUrl ?? '').toLowerCase().includes(needle);
    return inTitle || inTags || inUrl;
  });
}

export function useQuickSearch(
  docs: readonly DesktopDocSummaryDto[],
  query: string,
): {
  readonly results: readonly DesktopDocSummaryDto[];
  readonly loading: boolean;
  readonly activeIndex: number;
  readonly setActiveIndex: (next: number | ((prev: number) => number)) => void;
  readonly listRef: RefObject<HTMLDivElement | null>;
} {
  const [results, setResults] = useState<readonly DesktopDocSummaryDto[]>(docs);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(docs);
      setActiveIndex(0);
      setLoading(false);
      return undefined;
    }
    const bridge = window.clipopoBridge;
    if (!bridge) {
      setResults(filterDocsLocally(docs, trimmed));
      setActiveIndex(0);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void bridge
        .listDocs({ query: trimmed })
        .then((res) => {
          if (cancelled) return;
          setResults(res.ok ? res.value : filterDocsLocally(docs, trimmed));
          setActiveIndex(0);
        })
        .catch(() => {
          if (!cancelled) {
            setResults(filterDocsLocally(docs, trimmed));
            setActiveIndex(0);
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [docs, query]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex]);

  return { results, loading, activeIndex, setActiveIndex, listRef };
}

export function excerptFromMarkdown(contentMd: string): string | undefined {
  const cleaned = contentMd
    .replace(/^---[\s\S]*?---\s*/m, '')
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/[`*_>#~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? cleaned.slice(0, 180) : undefined;
}
