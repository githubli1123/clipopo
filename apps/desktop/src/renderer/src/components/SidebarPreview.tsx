import { useId, useRef, type FocusEvent, type PointerEvent } from 'react';
import { type Icon as UIIcon } from '@phosphor-icons/react';
import { useSidePreview } from '../hooks/useSidePreview.js';
import { useHoverPreviewState } from '../hooks/useWorkspaceEffects.js';
import styles from './SidebarPreview.module.css';

type Line = readonly [icon: UIIcon, label: string, text: string | undefined];

export function useSidebarPreview(
  enabled: boolean,
  blocked: boolean,
  title: string,
  lines: readonly Line[],
) {
  const row = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const preview = useHoverPreviewState(enabled, blocked);
  const open = preview.previewOpen && enabled && !blocked;
  useSidePreview(open, row, panel, preview.hideNow);
  return {
    hide: preview.hideNow,
    rowProps: {
      ref: row,
      onPointerEnter: (event: PointerEvent) => {
        if (!event.buttons && event.pointerType !== 'touch') preview.scheduleShow();
      },
      onPointerLeave: preview.scheduleHide,
      onPointerDown: preview.hideNow,
    },
    buttonProps: {
      'aria-describedby': open ? id : undefined,
      onFocus: (event: FocusEvent) => {
        if (event.currentTarget.matches(':focus-visible')) preview.showNow();
      },
      onBlur: preview.scheduleHide,
    },
    card: open && (
      <div
        id={id}
        ref={panel}
        popover="manual"
        role="tooltip"
        className={styles.preview}
        onPointerEnter={preview.keepOpen}
        onPointerLeave={preview.scheduleHide}
      >
        <div className={styles.title}>{title}</div>
        {lines.map(
          ([Icon, label, value]) =>
            value?.trim() && (
              <div className={styles.line} key={label}>
                <Icon size={14} aria-hidden="true" />
                <span>
                  <span className="sr-only">{label}</span>
                  {value}
                </span>
              </div>
            ),
        )}
      </div>
    ),
  };
}
