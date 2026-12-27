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
  role?: 'menu' | 'dialog';
}

export function Popover({ label, trigger, children, role = 'dialog' }: PopoverProps): JSX.Element {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<'first' | 'last' | null>(null);
  const close = () => {
    setOpen(null);
    button.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const el = panel.current;
    const target = button.current;
    if (!open || !el || !target) return;
    el.showPopover?.();
    positionPanel(target, el, 'end');
    const choices = el.querySelectorAll<HTMLElement>(
      'button:enabled, input:enabled, textarea:enabled, select:enabled, a[href], [tabindex="0"]',
    );
    (choices[open === 'last' ? choices.length - 1 : 0] ?? el).focus({ preventScroll: true });
    const events = new AbortController();
    const { signal } = events;
    function outside(e: Event) {
      if (e.target instanceof Node && !el?.contains(e.target) && !target?.contains(e.target)) {
        setOpen(null);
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
    window.addEventListener('blur', () => setOpen(null), { signal });
    return () => {
      events.abort();
      el.hidePopover?.();
    };
  }, [open]);

  return (
    <>
      {trigger({
        ref: button,
        'aria-haspopup': role,
        'aria-expanded': !!open,
        'aria-controls': open ? id : undefined,
        onClick: () => (open ? close() : setOpen('first')),
        onKeyDown: (event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            close();
          } else if (role === 'menu' && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            setOpen(event.key === 'ArrowUp' ? 'last' : 'first');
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
          role={role}
          aria-label={label}
          onKeyDown={(e) => {
            if (e.defaultPrevented || e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (role === 'menu' && e.key === 'Tab') close();
          }}
        >
          {children(close)}
        </div>
      )}
    </>
  );
}
