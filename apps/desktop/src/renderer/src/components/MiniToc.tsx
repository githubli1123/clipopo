import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
} from 'react';
import type { MarkdownHeading } from '../markdown-codec/index.js';
import { useHoverPreviewState } from '../hooks/useWorkspaceEffects.js';
import { useSidePreview } from '../hooks/useSidePreview.js';
import styles from './MiniToc.module.css';

interface MiniTocProps {
  readonly headings: readonly MarkdownHeading[];
  readonly activeHeadingId: string | null;
  readonly onSelectHeading: (id: string) => void;
}

const MAX_VISIBLE_DASHES = 18;

function sampleHeadings(headings: readonly MarkdownHeading[]): readonly MarkdownHeading[] {
  if (headings.length <= MAX_VISIBLE_DASHES) return headings;
  const step = (headings.length - 1) / (MAX_VISIBLE_DASHES - 1);
  const picked: MarkdownHeading[] = [];
  for (let i = 0; i < MAX_VISIBLE_DASHES; i += 1) {
    const item = headings[Math.round(i * step)];
    if (item && picked[picked.length - 1]?.id !== item.id) picked.push(item);
  }
  return picked;
}

function chapterExcerpt(id: string): string {
  let next = document.getElementById(id)?.nextElementSibling;
  while (next && !next.matches('h1, h2, h3, h4, h5, h6')) {
    if (next.matches('p, ul, ol, blockquote')) {
      const text = next.textContent?.replace(/\s+/g, ' ').trim();
      if (text) return text.slice(0, 180);
    }
    next = next.nextElementSibling;
  }
  return '';
}

export function MiniToc({ headings, activeHeadingId, onSelectHeading }: MiniTocProps): JSX.Element {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const preview = useHoverPreviewState(headings.length > 0, false);
  const { previewOpen: open, hideNow, showNow } = preview;
  const [peekIndex, setPeekIndex] = useState<number | null>(null);
  const [excerpt, setExcerpt] = useState('');
  const requestFocus = useRef(false);
  const activeIndex = Math.max(
    0,
    headings.findIndex((h) => h.id === activeHeadingId),
  );
  const index = peekIndex !== null && headings[peekIndex] ? peekIndex : activeIndex;
  const current = headings[index];

  const dismiss = useCallback(() => {
    requestFocus.current = false;
    if (popoverRef.current?.contains(document.activeElement)) {
      triggerRef.current?.focus({ preventScroll: true });
    }
    hideNow();
  }, [hideNow]);

  useSidePreview(open, triggerRef, popoverRef, dismiss);
  useLayoutEffect(() => {
    if (!open) {
      setPeekIndex(null);
      return;
    }
    if (requestFocus.current) {
      requestFocus.current = false;
      focusItem(activeIndex);
    } else {
      popoverRef.current
        ?.querySelector('[aria-current="location"]')
        ?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  useLayoutEffect(() => {
    if (open && current) setExcerpt(chapterExcerpt(current.id));
  }, [current, open]);

  if (!current) return <></>;
  const dashes = sampleHeadings(headings);
  const activeDashId = dashes.reduce<string | null>((closest, item) => {
    const targetIdx = headings.findIndex((h) => h.id === item.id);
    if (targetIdx <= activeIndex) return item.id;
    return closest;
  }, dashes[0]?.id ?? null);

  function focusItem(index: number): void {
    const buttons =
      popoverRef.current?.querySelectorAll<HTMLButtonElement>('button[data-toc-item]');
    if (!buttons || buttons.length === 0) return;
    const clamped = (index + buttons.length) % buttons.length;
    buttons[clamped]?.focus();
  }

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (open) focusItem(activeIndex);
      else {
        requestFocus.current = true;
        showNow();
      }
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      dismiss();
    }
  }

  function handleListKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.nativeEvent.isComposing) return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-toc-item]'),
    );
    const current = buttons.findIndex((el) => el === document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusItem(current + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusItem(current - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusItem(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusItem(buttons.length - 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
    }
  }

  return (
    <div
      className={styles.root}
      onPointerEnter={(event) => {
        if (!event.buttons && event.pointerType !== 'touch') preview.scheduleShow();
      }}
      onPointerLeave={() => {
        if (!popoverRef.current?.contains(document.activeElement)) preview.scheduleHide();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          dismiss();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-label="文档目录"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? dismiss() : showNow())}
        onKeyDown={handleTriggerKeyDown}
      >
        {dashes.map((h) => (
          <span
            key={h.id}
            className={styles.dash}
            data-major={h.level <= 2 || undefined}
            data-active={h.id === activeDashId || undefined}
            aria-hidden="true"
          />
        ))}
      </button>

      {open && (
        <div
          id={listId}
          popover="manual"
          ref={popoverRef}
          className={styles.popover}
          role="navigation"
          aria-label="文档目录"
          onKeyDown={handleListKeyDown}
        >
          <div className={styles.head}>
            <span className={styles.headTitle}>{current.text}</span>
            <span>
              {index + 1} / {headings.length}
            </span>
          </div>
          <div className={styles.excerpt}>{excerpt}</div>
          <div className={styles.list}>
            {headings.map((h, itemIndex) => {
              const isActive = h.id === activeHeadingId;
              return (
                <button
                  key={h.id}
                  type="button"
                  data-toc-item
                  data-level={Math.min(h.level, 4)}
                  data-active={isActive || undefined}
                  aria-current={isActive ? 'location' : undefined}
                  className={styles.item}
                  onFocus={() => setPeekIndex(itemIndex)}
                  onPointerEnter={() => setPeekIndex(itemIndex)}
                  onClick={() => {
                    dismiss();
                    onSelectHeading(h.id);
                  }}
                >
                  <span className={styles.itemText}>{h.text}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
