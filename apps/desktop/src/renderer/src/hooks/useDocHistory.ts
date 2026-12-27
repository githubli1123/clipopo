import { useCallback, useEffect, useState } from 'react';

interface HistoryState {
  readonly stack: readonly string[];
  readonly index: number;
}

const EMPTY_HISTORY: HistoryState = { stack: [], index: -1 };

export interface DocHistoryController {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly visit: (docId: string) => void;
  readonly goBack: () => string | null;
  readonly goForward: () => string | null;
}

export function useDocHistory(
  activeDocId: string | null,
  availableIds: readonly string[],
): DocHistoryController {
  const [history, setHistory] = useState<HistoryState>(EMPTY_HISTORY);

  useEffect(() => {
    const valid = new Set(availableIds);
    setHistory((prev) => {
      if (prev.stack.length === 0) return prev;
      const filtered: string[] = [];
      let nextIndex = -1;
      for (let i = 0; i < prev.stack.length; i += 1) {
        const id = prev.stack[i];
        if (!id || !valid.has(id)) continue;
        if (filtered[filtered.length - 1] === id) {
          if (i === prev.index) nextIndex = filtered.length - 1;
          continue;
        }
        filtered.push(id);
        if (i <= prev.index) nextIndex = filtered.length - 1;
      }
      if (filtered.length > 0 && nextIndex < 0) nextIndex = 0;
      if (
        filtered.length === prev.stack.length &&
        nextIndex === prev.index &&
        filtered.every((id, i) => id === prev.stack[i])
      ) {
        return prev;
      }
      return { stack: filtered, index: nextIndex };
    });
  }, [availableIds]);

  const visit = useCallback((docId: string) => {
    setHistory((prev) => {
      if (prev.index >= 0 && prev.stack[prev.index] === docId) return prev;
      const nextStack = [...prev.stack.slice(0, prev.index + 1), docId];
      return { stack: nextStack.slice(-50), index: Math.min(nextStack.length, 50) - 1 };
    });
  }, []);

  useEffect(() => {
    if (activeDocId) visit(activeDocId);
  }, [activeDocId, visit]);

  const goBack = useCallback((): string | null => {
    if (history.index <= 0) return null;
    const targetIndex = history.index - 1;
    const targetId = history.stack[targetIndex] ?? null;
    if (targetId) setHistory((prev) => ({ ...prev, index: Math.max(0, prev.index - 1) }));
    return targetId;
  }, [history]);

  const goForward = useCallback((): string | null => {
    if (history.index < 0 || history.index >= history.stack.length - 1) return null;
    const targetIndex = history.index + 1;
    const targetId = history.stack[targetIndex] ?? null;
    if (targetId) {
      setHistory((prev) => ({ ...prev, index: Math.min(prev.stack.length - 1, prev.index + 1) }));
    }
    return targetId;
  }, [history]);

  return {
    canGoBack: history.index > 0,
    canGoForward: history.index >= 0 && history.index < history.stack.length - 1,
    visit,
    goBack,
    goForward,
  };
}
