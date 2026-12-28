import { useEffect, useRef } from 'react';

// Radix handles forward entry. For ArrowUp wait for its initial focus before moving to the last action.
export function useMenuEntry(enterLast: boolean) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!enterLast) return;
    const element = panel.current;
    queueMicrotask(() => {
      if (!element?.isConnected) return;
      const choices = element.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
      choices[choices.length - 1]?.focus({ preventScroll: true });
    });
  }, [enterLast]);
  return panel;
}
