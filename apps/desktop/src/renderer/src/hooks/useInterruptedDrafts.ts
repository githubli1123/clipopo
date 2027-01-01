import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { z } from 'zod';

const DraftSchema = z.object({
  docId: z.string(),
  title: z.string(),
  contentMd: z.string(),
  owner: z.string(),
  id: z.string(),
  savedAt: z.number(),
});
type Draft = z.infer<typeof DraftSchema>;
type Source = {
  owner: string | null;
  reader: RefObject<(() => Draft | null) | null>;
  forget: (id: string) => void;
};
export const DraftSource = createContext<Source | null>(null);
const prefix = 'clipopo.draft.';
const key = (draft: Draft) => prefix + JSON.stringify([draft.owner, draft.docId, draft.id]);

function readDrafts(owner: string): Draft[] {
  const result: Draft[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (!name?.startsWith(prefix)) continue;
    const raw = localStorage.getItem(name);
    if (!raw) continue;
    let item: unknown;
    try {
      item = JSON.parse(raw);
    } catch {
      continue;
    }
    const draft = DraftSchema.safeParse(item);
    if (draft.success && draft.data.owner === owner && name === key(draft.data))
      result.push(draft.data);
  }
  return result.sort((a, b) => b.savedAt - a.savedAt);
}

export function useInterruptedDrafts(accountKey: string | null) {
  const current = useRef<(() => Draft | null) | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [storageError, setStorageError] = useState(false);
  const forget = useCallback((id: string) => {
    setDrafts((previous) => previous.filter((item) => item.id !== id));
  }, []);
  const source = useMemo(
    () => ({ reader: current, owner: accountKey, forget }),
    [accountKey, forget],
  );
  useLayoutEffect(() => {
    if (!accountKey) return;
    try {
      const stored = readDrafts(accountKey);
      setDrafts((previous) => [
        ...previous,
        ...stored.filter((item) => !previous.some((d) => d.id === item.id)),
      ]);
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, [accountKey]);
  const keepDraft = useCallback(() => {
    const draft = current.current?.();
    if (!draft || draft.owner !== accountKey) return;
    setDrafts((previous) => [draft, ...previous.filter((item) => item.id !== draft.id)]);
  }, [accountKey]);
  const pending = drafts.find((item) => item.owner === accountKey);
  const dismiss = () => {
    if (!pending) return;
    try {
      localStorage.removeItem(key(pending));
      forget(pending.id);
    } catch {
      setStorageError(true);
    }
  };
  return { source, keepDraft, pending, dismiss, storageError };
}

// The key belongs to one editor lifetime. A second edit cannot replace an unrecovered draft.
export function useDraftBackup(
  read: () => Pick<Draft, 'docId' | 'title' | 'contentMd'> | null,
  report: (message: string) => void,
) {
  const source = useContext(DraftSource);
  const latest = useRef({ read, report });
  latest.current = { read, report };
  const backup = useMemo(() => {
    const owner = source?.owner;
    if (!owner || !source) return null;
    const id = crypto.randomUUID();
    let timer: number | undefined;
    let last: Draft | null = null;
    let failed = false;
    const stop = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };
    function persist() {
      stop();
      const draft = latest.current.read();
      if (!draft || !owner) return null;
      last = { ...draft, owner, id, savedAt: Date.now() };
      try {
        localStorage.setItem(key(last), JSON.stringify(last));
        failed = false;
      } catch {
        if (!failed) latest.current.report('无法备份草稿到本机，请先保存或复制正文再退出。');
        failed = true;
      }
      return last;
    }
    return {
      persist,
      beforeUnload(this: void, event: BeforeUnloadEvent) {
        if (persist() && failed) {
          event.preventDefault();
          event.returnValue = true;
        }
      },
      schedule() {
        if (!last) persist();
        else if (timer === undefined) timer = window.setTimeout(persist, 200);
      },
      clear() {
        stop();
        if (!last) return;
        try {
          localStorage.removeItem(key(last));
          source.forget(id);
          last = null;
        } catch {
          latest.current.report('文档已保存，本机草稿清理失败。');
        }
      },
    };
  }, [source]);
  useLayoutEffect(() => {
    if (!backup || !source) return;
    source.reader.current = backup.persist;
    window.addEventListener('beforeunload', backup.beforeUnload);
    window.addEventListener('pagehide', backup.persist);
    return () => {
      backup.persist();
      source.reader.current = null;
      window.removeEventListener('beforeunload', backup.beforeUnload);
      window.removeEventListener('pagehide', backup.persist);
    };
  }, [backup, source]);
  return backup;
}
