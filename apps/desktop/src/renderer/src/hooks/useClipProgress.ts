import { useEffect, useState } from 'react';
import type { ClipProgressEvent } from '../../../shared/ipc.js';

export function useClipProgress(clipping: boolean): ClipProgressEvent | null {
  const [progress, setProgress] = useState<ClipProgressEvent | null>(null);

  useEffect(() => {
    if (!clipping) {
      return undefined;
    }
    const unsub = window.clipopoBridge?.onClipProgress?.((event) => {
      setProgress(event);
    });
    return () => {
      unsub?.();
      setProgress(null);
    };
  }, [clipping]);

  return clipping ? progress : null;
}
