import type { JSX } from 'react';
import styles from './ProgressRing.module.css';

export interface ProgressRingProps {
  /** Progress from 0 to 100. Pass null for an indeterminate gentle spin. */
  readonly value: number | null;
  readonly size?: number;
  readonly strokeWidth?: number;
  readonly tone?: 'accent' | 'on-accent';
  readonly className?: string;
}

export function ProgressRing({
  value,
  size = 14,
  strokeWidth = 2,
  tone = 'accent',
  className,
}: ProgressRingProps): JSX.Element {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = value === null ? null : Math.max(0, Math.min(100, value));
  const dashArray =
    clamped === null
      ? `${(circumference * 0.28).toFixed(2)} ${circumference.toFixed(2)}`
      : `${circumference.toFixed(2)} ${circumference.toFixed(2)}`;
  const dashOffset = clamped === null ? 0 : circumference * (1 - clamped / 100);
  const center = size / 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      className={[styles.ring, clamped === null ? styles.indeterminate : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
      data-tone={tone}
      aria-hidden="true"
    >
      <circle
        className={styles.track}
        cx={center}
        cy={center}
        r={radius}
        strokeWidth={strokeWidth}
        fill="none"
      />
      <circle
        className={styles.indicator}
        cx={center}
        cy={center}
        r={radius}
        strokeWidth={strokeWidth}
        strokeDasharray={dashArray}
        strokeDashoffset={dashOffset.toFixed(2)}
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}
