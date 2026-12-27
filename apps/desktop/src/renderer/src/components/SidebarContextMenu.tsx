import { useLayoutEffect, useRef, type JSX, type KeyboardEvent } from 'react';
import type { MenuAction } from './ui/index.js';
import overlayStyles from './ui/Overlays.module.css';

interface SidebarContextMenuProps {
  readonly x: number;
  readonly y: number;
  readonly label: string;
  readonly groups: readonly (readonly MenuAction[])[];
  readonly onClose: () => void;
}

export function SidebarContextMenu({
  x,
  y,
  label,
  groups,
  onClose,
}: SidebarContextMenuProps): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    el.showPopover?.();
    const edge = 8;
    const width = el.offsetWidth || 220;
    const height = el.offsetHeight || 140;
    el.style.left = `${Math.round(Math.max(edge, Math.min(x, window.innerWidth - width - edge)))}px`;
    el.style.top = `${Math.round(Math.max(edge, Math.min(y, window.innerHeight - height - edge)))}px`;
    const first = el.querySelector<HTMLButtonElement>('button:enabled');
    (first ?? el).focus({ preventScroll: true });

    const events = new AbortController();
    const { signal } = events;
    function onOutside(event: Event): void {
      if (event.target instanceof Node && !el?.contains(event.target)) {
        onClose();
      }
    }
    document.addEventListener('pointerdown', onOutside, { signal, capture: true });
    document.addEventListener('contextmenu', onOutside, { signal, capture: true });
    window.addEventListener('resize', onClose, { signal });
    window.addEventListener('scroll', onClose, { signal, capture: true });
    window.addEventListener('blur', onClose, { signal });
    return () => {
      events.abort();
      el.hidePopover?.();
    };
  }, [x, y, onClose]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'Tab') {
      onClose();
      return;
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
    );
    if (items.length === 0) return;
    const index = items.findIndex((item) => item === document.activeElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (index + items.length - 1) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next >= 0) {
      event.preventDefault();
      items[next]?.focus();
    }
  }

  return (
    <div
      ref={panelRef}
      popover="manual"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      className={overlayStyles.floating}
      onKeyDown={onKeyDown}
    >
      <div className={overlayStyles.menu}>
        {groups
          .filter((group) => group.length > 0)
          .map((group, groupIndex) => (
            <div key={groupIndex} role="group">
              {groupIndex > 0 && <div role="separator" className={overlayStyles.divider} />}
              {group.map(({ label: text, icon: Icon, danger, disabled, onSelect }) => (
                <button
                  key={text}
                  type="button"
                  role="menuitem"
                  disabled={disabled}
                  data-danger={danger}
                  tabIndex={-1}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose();
                    onSelect();
                  }}
                >
                  <Icon size={16} strokeWidth={1.65} aria-hidden="true" />
                  <span>{text}</span>
                </button>
              ))}
            </div>
          ))}
      </div>
    </div>
  );
}
