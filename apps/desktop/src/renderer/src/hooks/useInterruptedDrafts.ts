import { createContext, useCallback, useRef, useState, type RefObject } from 'react';

type Draft = { docId: string; title: string; contentMd: string };
type InterruptedDraft = Draft & { owner: string };

export const DraftSource = createContext<RefObject<(() => Draft | null) | null> | null>(null);

export function useInterruptedDrafts(accountKey: string | null) {
  const source = useRef<(() => Draft | null) | null>(null);
  const [drafts, setDrafts] = useState<InterruptedDraft[]>([]);
  const keepDraft = useCallback(() => {
    const draft = source.current?.();
    if (!draft || !accountKey) return;
    setDrafts((previous) => [
      { ...draft, owner: accountKey },
      ...previous.filter((item) => item.owner !== accountKey || item.docId !== draft.docId),
    ]);
  }, [accountKey]);

  const pending = drafts.find((item) => item.owner === accountKey);
  const dismiss = () => setDrafts((previous) => previous.filter((item) => item !== pending));
  return { source, keepDraft, pending, dismiss };
}
