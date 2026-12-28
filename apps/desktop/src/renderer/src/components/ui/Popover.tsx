import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type JSX,
  type ReactNode,
} from 'react';
import { positionPanel } from './floating.js';
import styles from './Overlays.module.css';

type TriggerProps = Pick<
  ComponentProps<'button'>,
  'ref' | 'aria-haspopup' | 'aria-expanded' | 'aria-controls' | 'onClick' | 'onKeyDown'
>;

interface PopoverProps {
  label: string;
  trigger: (props: TriggerProps) => JSX.Element;
  children: (close: () => void) => ReactNode;
}

export function Popover({ label, trigger, children }: PopoverProps): JSX.Element {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const el = panel.current;
    const target = button.current;
    if (!open || !el || !target) return;
    el.showPopover?.();
    positionPanel(target, el, 'end');
    const choice = el.querySelector<HTMLElement>(
      'button:enabled, input:enabled, textarea:enabled, select:enabled, a[href], [tabindex="0"]',
    );
    (choice ?? el).focus({ preventScroll: true });
    const events = new AbortController();
    const { signal } = events;
    function outside(e: Event) {
      if (e.target instanceof Node && !el?.contains(e.target) && !target?.contains(e.target)) {
        setOpen(false);
      }
    }
    document.addEventListener('pointerdown', outside, { signal, capture: true });
    document.addEventListener('focusin', outside, { signal, capture: true });
    window.addEventListener('resize', close, { signal });
    window.addEventListener(
      'scroll',
      (e) => {
        if (!(e.target instanceof Node && el.contains(e.target))) close();
      },
      { signal, capture: true },
    );
    window.addEventListener('blur', () => setOpen(false), { signal });
    return () => {
      events.abort();
      el.hidePopover?.();
    };
  }, [open]);

  return (
    <>
      {trigger({
        ref: button,
        'aria-haspopup': 'dialog',
        'aria-expanded': !!open,
        'aria-controls': open ? id : undefined,
        onClick: () => (open ? close() : setOpen(true)),
        onKeyDown: (event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            close();
          }
        },
      })}
      {open && (
        <div
          id={id}
          ref={panel}
          popover="manual"
          className={styles.floating}
          tabIndex={-1}
          role="dialog"
          aria-label={label}
          onKeyDown={(e) => {
            if (e.defaultPrevented || e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
        >
          {children(close)}
        </div>
      )}
    </>
  );
}
