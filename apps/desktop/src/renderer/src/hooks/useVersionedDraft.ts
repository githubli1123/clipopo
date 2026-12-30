import { useRef, useState } from 'react';
import type { DesktopDocDto } from '../../../shared/ipc.js';
import { toErrorMessage, type SaveDraft } from './clipopoAppActions.js';

type Choice = 'overwrite' | 'copy';

export function useVersionedDraft(doc: DesktopDocDto, readOnly: boolean, write: SaveDraft) {
  // The displayed document can refresh while the editor still holds an earlier draft.
  const baseVersion = useRef(doc.baseVersion);
  const [conflict, setConflict] = useState<DesktopDocDto | null>(null);
  const [error, setError] = useState('');
  const [resolving, setResolving] = useState(false);
  const choice = useRef<Choice | null>(null);

  async function save(id: string, title: string, contentMd: string): Promise<boolean> {
    if (readOnly) {
      setError('当前只读，请联网并同步后重试。');
      return false;
    }
    const action = choice.current;
    if (conflict && !action) return false;
    choice.current = null;
    setError('');
    try {
      const result = await write({
        id,
        title,
        contentMd,
        baseVersion: conflict?.baseVersion ?? baseVersion.current,
        ...(action === 'overwrite' ? { forceOverwrite: true } : {}),
        ...(action === 'copy' ? { copy: true } : {}),
      });
      if ('conflict' in result) {
        setConflict(result.conflict);
        return false;
      }
      baseVersion.current = result.baseVersion;
      setConflict(null);
      return true;
    } catch (reason) {
      setError(toErrorMessage(reason, '连接失败，请重试。'));
      return false;
    }
  }

  async function resolve(action: Choice, flush: () => Promise<boolean>) {
    choice.current = action;
    setResolving(true);
    try {
      if (await flush()) setConflict(null);
    } finally {
      choice.current = null;
      setResolving(false);
    }
  }
  return { save, resolve, conflict, resolving, error, dismiss: () => setConflict(null) };
}
