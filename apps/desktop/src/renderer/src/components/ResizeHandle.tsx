import { useRef, useState, type JSX, type KeyboardEvent, type PointerEvent } from 'react';
import styles from './ResizeHandle.module.css';

interface ResizeHandleProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly defaultValue: number;
  readonly side: 'left' | 'right';
  readonly onChange: (next: number) => void;
}

export function ResizeHandle(props: ResizeHandleProps): JSX.Element {
  const { label, value, min, max, defaultValue, side, onChange } = props;
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; value: number } | null>(null);

  function clamp(next: number): number {
    return Math.round(Math.max(min, Math.min(max, next)));
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    startRef.current = { x: event.clientX, value };
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const prevSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    function onMove(moveEvent: globalThis.PointerEvent): void {
      const origin = startRef.current;
      if (!origin) return;
      const delta = moveEvent.clientX - origin.x;
      const next = side === 'left' ? origin.value + delta : origin.value - delta;
      onChange(clamp(next));
    }

    function onUp(): void {
      startRef.current = null;
      setDragging(false);
      document.body.style.userSelect = prevSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    event.preventDefault();
    if (event.key === 'Home') {
      onChange(min);
      return;
    }
    if (event.key === 'End') {
      onChange(max);
      return;
    }
    const step = event.shiftKey ? 24 : 10;
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const signedDelta = side === 'left' ? direction * step : -direction * step;
    onChange(clamp(value + signedDelta));
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      data-side={side}
      data-dragging={dragging || undefined}
      className={styles.handle}
      onPointerDown={onPointerDown}
      onDoubleClick={() => onChange(clamp(defaultValue))}
      onKeyDown={onKeyDown}
    />
  );
}
