import { useLayoutEffect, type RefObject } from 'react';
import { positionPanel } from '../components/ui/floating.js';

export function useSidePreview(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  dismiss: () => void,
): void {
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const anchor = anchorRef.current;
    if (!open || !panel || !anchor) return;
    panel.showPopover?.();

    const place = () => {
      const edge = 8;
      const gap = 6;
      const rect = anchor.getBoundingClientRect();
      const maxLeft = window.innerWidth - panel.offsetWidth - edge;
      const right = rect.right + gap;
      const left = right <= maxLeft ? right : rect.left - gap - panel.offsetWidth;
      if (left < edge) {
        // In an overlay sidebar there may be no room on either side of the row.
        positionPanel(anchor, panel, 'center');
        return;
      }
      const top = Math.min(rect.top, window.innerHeight - panel.offsetHeight - edge);
      panel.style.left = Math.round(Math.max(edge, Math.min(left, maxLeft))) + 'px';
      panel.style.top = Math.round(Math.max(edge, top)) + 'px';
    };
    place();
    // An excerpt may arrive after the panel opens near the bottom of the window.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(panel);
    const events = new AbortController();
    const { signal } = events;
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !panel.contains(event.target) &&
        !anchor.contains(event.target)
      )
        dismiss();
    };
    window.addEventListener('pointerdown', outside, { signal, capture: true });
    window.addEventListener(
      'scroll',
      (event) => {
        if (!(event.target instanceof Node && panel.contains(event.target))) dismiss();
      },
      { signal, capture: true },
    );
    window.addEventListener('resize', dismiss, { signal });
    window.addEventListener('blur', dismiss, { signal });
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
          event.preventDefault();
          dismiss();
        }
      },
      { signal, capture: true },
    );

    return () => {
      events.abort();
      observer?.disconnect();
      panel.hidePopover?.();
    };
  }, [open, anchorRef, panelRef, dismiss]);
}
