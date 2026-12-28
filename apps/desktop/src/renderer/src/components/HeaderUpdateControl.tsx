import { ArrowCircleUpIcon } from '@phosphor-icons/react';
import type { JSX } from 'react';
import type { HeaderUpdateView } from '../hooks/useAppUpdate.js';
import { ProgressRing, Tooltip } from './ui/index.js';
import styles from './HeaderUpdateControl.module.css';

export interface HeaderUpdateControlProps {
  readonly view: HeaderUpdateView;
  readonly compact?: boolean;
  readonly applyingUpdate?: boolean;
  readonly onApplyUpdate: () => void;
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function formatPercentLabel(progress: number | null): string {
  return progress === null ? '...' : `${String(Math.round(progress))}%`;
}

function buildActiveTooltip(view: HeaderUpdateView): string {
  if (view.phase === 'verifying') {
    return `正在校验更新 v${view.version}...`;
  }
  if (view.phase === 'extracting') {
    return `正在解压更新 v${view.version}...`;
  }
  if (view.progress !== null && view.transferredBytes !== null && view.totalBytes !== null) {
    return `正在下载更新 v${view.version} · ${String(Math.round(view.progress))}% (${formatMegabytes(view.transferredBytes)} / ${formatMegabytes(view.totalBytes)})`;
  }
  if (view.progress !== null) {
    return `正在下载更新 v${view.version} · ${String(Math.round(view.progress))}%`;
  }
  return `正在下载更新 v${view.version}...`;
}

export function HeaderUpdateControl({
  view,
  compact = false,
  applyingUpdate = false,
  onApplyUpdate,
}: HeaderUpdateControlProps): JSX.Element {
  if (view.phase === 'downloading' || view.phase === 'verifying' || view.phase === 'extracting') {
    const shortLabel =
      view.phase === 'verifying'
        ? '校验中'
        : view.phase === 'extracting'
          ? '解压中'
          : formatPercentLabel(view.progress);
    const fullLabel = buildActiveTooltip(view);

    return (
      <span
        role="status"
        aria-live="polite"
        aria-label={fullLabel}
        tabIndex={0}
        className={[styles.progressPill, compact ? styles.compact : ''].filter(Boolean).join(' ')}
      >
        <ProgressRing
          value={view.phase === 'downloading' ? view.progress : null}
          size={14}
          strokeWidth={2}
          tone="accent"
        />
        <span className={compact ? 'sr-only' : styles.tabular}>{shortLabel}</span>
        <Tooltip label={fullLabel} />
      </span>
    );
  }

  const isInstalling = view.phase === 'installing' || applyingUpdate;
  if (isInstalling) {
    const isRestarting = view.installStage === 'restarting';
    const label = isRestarting
      ? '正在重启...'
      : view.progress !== null
        ? `准备安装 · ${String(Math.round(view.progress))}%`
        : '准备安装...';
    const accessibleLabel = isRestarting
      ? `正在重启并安装更新 v${view.version}`
      : view.progress !== null
        ? `正在准备安装更新 v${view.version} · ${String(Math.round(view.progress))}%`
        : `正在准备安装更新 v${view.version}`;

    return (
      <button
        type="button"
        className={[styles.updatePill, compact ? styles.compact : ''].filter(Boolean).join(' ')}
        disabled
        aria-busy="true"
        aria-label={accessibleLabel}
      >
        <ProgressRing
          value={isRestarting ? 100 : view.progress}
          size={14}
          strokeWidth={2}
          tone="on-accent"
        />
        <span className={compact ? 'sr-only' : styles.tabular}>{label}</span>
      </button>
    );
  }

  const title = view.notes?.trim()
    ? `更新到 v${view.version}\n${view.notes.trim()}`
    : `更新到 v${view.version}`;

  return (
    <button
      type="button"
      className={[styles.updatePill, compact ? styles.compact : ''].filter(Boolean).join(' ')}
      onClick={onApplyUpdate}
      title={title}
      aria-label={`更新 v${view.version}`}
    >
      <ArrowCircleUpIcon size={14} aria-hidden="true" />
      <span className={compact ? 'sr-only' : undefined}>{`更新 v${view.version}`}</span>
    </button>
  );
}
