import { type JSX } from 'react';
import { positionPanel } from './floating.js';
import styles from './Overlays.module.css';

function attachTooltip(tip: HTMLSpanElement | null) {
  const target = tip?.parentElement;
  if (!target || !tip) return;
  const events = new AbortController();
  const { signal } = events;
  let dismissal: AbortController | undefined;
  let timer: number | undefined;
  let shown = false;
  function hide() {
    window.clearTimeout(timer);
    dismissal?.abort();
    if (shown) tip?.hidePopover?.();
    shown = false;
  }
  function dismiss(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.isComposing) return;
    if (shown) {
      event.preventDefault();
      event.stopPropagation();
    }
    hide();
  }
  const schedule = (event: PointerEvent | FocusEvent) => {
    if ('buttons' in event && (event.buttons || event.pointerType === 'touch')) return;
    if (event.type === 'focus' && !target.matches(':focus-visible')) return;
    hide();
    dismissal = new AbortController();
    const watch = { signal: dismissal.signal, capture: true };
    window.addEventListener('keydown', dismiss, watch);
    window.addEventListener('scroll', hide, watch);
    window.addEventListener('blur', hide, { signal: dismissal.signal });
    window.addEventListener('resize', hide, watch);
    timer = window.setTimeout(() => {
      if (!target.isConnected || target.matches(':disabled, [aria-expanded=true]')) return;
      tip.showPopover?.();
      positionPanel(target, tip, 'center');
      shown = true;
    }, 500);
  };
  target.addEventListener('pointerenter', schedule, { signal });
  target.addEventListener('focus', schedule, { signal });
  target.addEventListener('blur', hide, { signal });
  target.addEventListener('pointerleave', hide, { signal });
  target.addEventListener('pointerdown', hide, { signal });
  return () => {
    hide();
    events.abort();
  };
}

// The button supplies the accessible name. The hint adds the optional shortcut.
export function Tooltip({ label, shortcut }: { label: string; shortcut?: string }): JSX.Element {
  return (
    <span popover="manual" role="tooltip" ref={attachTooltip} className={styles.tooltip}>
      {label}
      {shortcut && <kbd>{shortcut}</kbd>}
    </span>
  );
}
