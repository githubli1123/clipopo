import { useRef, useState, type JSX, type KeyboardEvent } from 'react';
import type { MarkdownHeading } from '../markdown-codec/index.js';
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

export function MiniToc({ headings, activeHeadingId, onSelectHeading }: MiniTocProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  if (headings.length === 0) return <></>;

  const activeIndex = Math.max(
    0,
    headings.findIndex((h) => h.id === activeHeadingId),
  );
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
      setOpen(true);
      window.setTimeout(() => focusItem(activeIndex), 0);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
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
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    }
  }

  return (
    <div
      className={styles.root}
      data-open={open || undefined}
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={() => setOpen(false)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-label="文档目录"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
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

      <div
        ref={popoverRef}
        className={styles.popover}
        role="navigation"
        aria-label="文档目录"
        onKeyDown={handleListKeyDown}
      >
        <div className={styles.head}>
          <span className={styles.headTitle}>文档目录</span>
          <span>
            {activeIndex + 1} / {headings.length}
          </span>
        </div>
        {headings.map((h) => {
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
              onClick={() => {
                onSelectHeading(h.id);
                setOpen(false);
              }}
            >
              <span className={styles.itemText}>{h.text}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
