import { useEffect, useState } from 'react';
import type { DesktopDocSummaryDto } from '../../../shared/ipc.js';
import { requireBridge, toErrorMessage } from './clipopoAppActions.js';

export function useRecycleBin(onRestored: () => Promise<void>) {
  const [docs, setDocs] = useState<DesktopDocSummaryDto[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [restoring, setRestoring] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void requireBridge()
      .listDocs({ deletedOnly: true })
      .then((result) => {
        if (!active) return;
        if (!result.ok) setError(result.error.message);
        else setDocs(result.value);
      })
      .catch((reason: unknown) => {
        if (active) setError(toErrorMessage(reason));
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  async function restore(id: string) {
    setError('');
    setRestoring(id);
    try {
      const result = await requireBridge().restoreDoc(id);
      if (!result.ok) setError(result.error.message);
      else {
        setDocs((current) => current?.filter((doc) => doc.id !== id) ?? null);
        await onRestored();
      }
    } catch (reason) {
      setError(toErrorMessage(reason));
    } finally {
      setRestoring(null);
    }
  }
  return {
    docs,
    error,
    restoring,
    restore,
    retry: () => {
      setError('');
      setAttempt((n) => n + 1);
    },
  };
}
