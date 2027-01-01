import type { ClipTraceRecord } from '@clipopo/shared';
import {
  ArrowCounterClockwiseIcon,
  ArrowSquareOutIcon,
  DownloadSimpleIcon,
  GlobeIcon,
  SpinnerGapIcon,
  WarningIcon,
  XCircleIcon,
} from '@phosphor-icons/react';
import type { JSX } from 'react';
import type { ArticleReparseMode, DesktopDocDto, VideoReparseMode } from '../../../shared/ipc.js';
import { isSafeHttpUrl } from '../utils/markdown.js';
import { detectDocDegradedStatus, type ActiveReparseStatus } from '../utils/reparse.js';
import { Button } from './ui/index.js';
import styles from './DocumentReparseBanner.module.css';

export interface DocumentReparseBannerProps {
  readonly doc: DesktopDocDto;
  readonly editMode: boolean;
  readonly trace?: ClipTraceRecord | null;
  readonly activeReparse?: ActiveReparseStatus | null;
  readonly onInspectReparse?: (status: ActiveReparseStatus) => void;
  readonly onCancelReparse?: (status: ActiveReparseStatus) => void;
  readonly onOpenReparse?: (
    doc: DesktopDocDto,
    preset?: {
      readonly articleMode?: ArticleReparseMode;
      readonly videoMode?: VideoReparseMode;
    },
  ) => void;
  readonly onQuickRepairMedia?: (docId: string) => void;
  readonly onOpenBrowser?: (url: string) => void;
}

export function DocumentReparseBanner(props: DocumentReparseBannerProps): JSX.Element | null {
  const {
    doc,
    editMode,
    trace = null,
    activeReparse = null,
    onInspectReparse,
    onCancelReparse,
    onOpenReparse,
    onQuickRepairMedia,
    onOpenBrowser,
  } = props;

  // The workbench already shows both actions after the verification page closes.
  if (activeReparse?.verification === 'closed') return null;
  if (activeReparse) {
    return (
      <div
        className={styles.banner}
        data-tone={activeReparse.verification ? 'warning' : 'running'}
        role="status"
      >
        <div className={styles.main}>
          {activeReparse.verification ? (
            <WarningIcon size={14} className={styles.icon} aria-hidden="true" />
          ) : (
            <SpinnerGapIcon
              size={14}
              className={`${styles.icon} ${styles.spin}`}
              aria-hidden="true"
            />
          )}
          <span className={styles.text}>
            {activeReparse.label}：{activeReparse.message}
          </span>
        </div>
        <div className={styles.actions}>
          {onInspectReparse && (
            <Button
              variant="ghost"
              icon={ArrowSquareOutIcon}
              onClick={() => onInspectReparse(activeReparse)}
            >
              {activeReparse.verification ? '查看任务' : '查看进度'}
            </Button>
          )}
          {onCancelReparse && (
            <Button
              variant="ghost"
              icon={XCircleIcon}
              onClick={() => onCancelReparse(activeReparse)}
            >
              取消
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (editMode || !onOpenReparse) {
    return null;
  }

  const degraded = detectDocDegradedStatus(doc, trace);
  if (!degraded) {
    return null;
  }

  const safeSourceUrl = doc.sourceUrl && isSafeHttpUrl(doc.sourceUrl) ? doc.sourceUrl : null;

  return (
    <div className={styles.banner} data-tone="warning" role="status">
      <div className={styles.main}>
        <WarningIcon size={14} className={styles.icon} aria-hidden="true" />
        <span className={styles.text}>{degraded.message}</span>
      </div>
      <div className={styles.actions}>
        {degraded.kind === 'missing_media' && onQuickRepairMedia && (
          <Button icon={DownloadSimpleIcon} onClick={() => onQuickRepairMedia(doc.id)}>
            补抓缺失图片
          </Button>
        )}
        {safeSourceUrl && onOpenBrowser && (
          <Button variant="ghost" icon={GlobeIcon} onClick={() => onOpenBrowser(safeSourceUrl)}>
            内置浏览器打开
          </Button>
        )}
        <Button
          icon={ArrowCounterClockwiseIcon}
          onClick={() =>
            onOpenReparse(doc, {
              articleMode: degraded.suggestedArticleMode,
              videoMode: degraded.suggestedVideoMode,
            })
          }
        >
          重新解析...
        </Button>
      </div>
    </div>
  );
}
