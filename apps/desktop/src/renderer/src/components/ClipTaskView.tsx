import {
  ArrowCounterClockwiseIcon,
  ArticleIcon,
  FilmStripIcon,
  ClockIcon,
  CopyIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeIcon,
  ShieldWarningIcon,
  SpinnerGapIcon,
  TrashIcon,
  WarningIcon,
  XCircleIcon,
} from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import type { ClipTaskDto, VerifyTask } from '../../../shared/ipc.js';
import { useTargetDiagnosticTrace } from '../hooks/useDiagnostics.js';
import { domainLabelFromUrl, isSafeHttpUrl } from '../utils/markdown.js';
import { waitingTaskLabel } from '../utils/reparse.js';
import { Button, IconButton } from './ui/index.js';
import { useVerificationExpired } from '../hooks/useVerificationExpired.js';
import { VerificationActions } from './VerificationNotice.js';
import styles from './TaskView.module.css';

interface ClipTaskViewProps {
  readonly task: ClipTaskDto;
  readonly onCancel: (taskId: string) => void;
  readonly onVerify: (input: VerifyTask) => Promise<void>;
  readonly onRetry: (taskId: string) => void;
  readonly onDismiss: (taskId: string) => void;
  readonly onCopyUrl: (url: string) => void;
  readonly onOpenDoc?: (docId: string) => void;
  readonly onOpenBrowser?: (url: string) => void;
}

function statusBadgeLabel(task: ClipTaskDto): string {
  if (task.status === 'failed') return task.analysis || task.credits ? '云端处理失败' : '采集失败';
  if (task.stage === 'processing_ai') return '云端分析中';
  if (task.status === 'queued') return '排队中';
  if (task.stage === 'waiting_user') return waitingTaskLabel(task);
  if (task.stage === 'archiving')
    return task.reparseMode === 'repair_media' ? '正在补抓图片' : '正在归档';
  if (task.stage === 'extracting') return '正在提取内容';
  return '采集中';
}

export function ClipTaskView(props: ClipTaskViewProps): JSX.Element {
  const { task, onCancel, onRetry, onDismiss, onCopyUrl, onOpenDoc, onOpenBrowser } = props;
  const [busy, setBusy] = useState(false);
  const verify = async (action: VerifyTask['action']) => {
    if (busy) return;
    setBusy(true);
    try {
      await props.onVerify({ taskId: task.id, action });
    } finally {
      setBusy(false);
    }
  };
  const analysis = Boolean(task.analysis || task.credits);
  const longVideo = task.gateKind === 'long_video';
  const SourceIcon = analysis || task.video ? FilmStripIcon : ArticleIcon;
  const expires = task.verificationExpiresAt;
  const expired = useVerificationExpired(expires);
  const domain = domainLabelFromUrl(task.url, 'article_clip');
  const articleFailed = task.status === 'failed' && !analysis && !task.video;
  const repairFailed = task.status === 'failed' && task.reparseMode === 'repair_media';
  const canOpenBrowser = repairFailed && Boolean(onOpenBrowser) && isSafeHttpUrl(task.url);
  const { trace, openFolder } = useTargetDiagnosticTrace({
    taskId: task.id,
    enabled: articleFailed,
  });

  const tone =
    task.status === 'failed'
      ? 'failed'
      : task.stage === 'waiting_user'
        ? 'waiting'
        : task.status === 'running'
          ? 'running'
          : 'queued';

  return (
    <div className="canvas-scroll">
      <div className={`canvas-inner ${styles.wrap}`}>
        <div className={styles.card}>
          <div className={styles.head}>
            <div className={styles.sourceMeta}>
              <SourceIcon size={16} aria-hidden="true" />
              <span>{task.siteLabel ?? domain.label}</span>
            </div>
            <span className={styles.statusPill} data-tone={tone}>
              {task.status === 'running' && task.stage !== 'waiting_user' && (
                <SpinnerGapIcon size={14} className={styles.spin} aria-hidden="true" />
              )}
              {task.status === 'queued' && <ClockIcon size={14} aria-hidden="true" />}
              {task.analysis &&
                task.status === 'failed' &&
                ' 请从原笔记再次发起，已完成的相同步骤不会重复扣分。'}
              {tone === 'waiting' && <ShieldWarningIcon size={14} aria-hidden="true" />}
              {task.status === 'failed' && <WarningIcon size={14} aria-hidden="true" />}
              <span>{expired ? '接管已到期' : statusBadgeLabel(task)}</span>
            </span>
          </div>

          <h1 className={styles.title}>{task.displayTitle}</h1>

          {isSafeHttpUrl(task.url) && (
            <div className={styles.urlBar}>
              <span className={styles.urlText} title={task.url}>
                {task.url}
              </span>
              <IconButton
                size="small"
                icon={CopyIcon}
                label="复制来源链接"
                onClick={() => onCopyUrl(task.url)}
              />
            </div>
          )}

          <div
            className={styles.messageBox}
            data-tone={tone}
            role={tone === 'failed' ? 'alert' : 'status'}
          >
            <span>
              {expired
                ? '本次接管已到期，请在任务刷新后重新接管。'
                : task.status === 'failed'
                  ? (task.error ?? task.message)
                  : task.message}
              {!expired &&
                tone === 'waiting' &&
                !longVideo &&
                (expires
                  ? ' 请在 ' +
                    new Date(expires).toLocaleTimeString() +
                    ' 前完成，超时后需重新接管。'
                  : '。接管后有 10 分钟完成验证。')}
            </span>
          </div>

          {task.credits && (
            <div className={styles.credits} role="status">
              <span>预估 {task.credits.estimated} 分</span>
              <span>预留 {task.credits.reserved} 分</span>
              <span>已消耗 {task.credits.consumed} 分</span>
              {task.credits.reserved > 0 && <span>中止后退回当前预留，已消耗的积分不变。</span>}
            </div>
          )}

          {articleFailed && trace && trace.steps.length > 0 && (
            <details className={styles.traceCard}>
              <summary className={styles.traceSummary}>
                查看采集步骤记录（{trace.steps.length} 步，总耗时 {trace.totalDurationMs} ms）
              </summary>
              <div className={styles.traceList}>
                {trace.steps.map((s, idx) => (
                  <div key={`${s.startedAt}-${String(idx)}`} className={styles.traceRow}>
                    <span className={styles.traceBadge}>{s.step}</span>
                    <span className={styles.traceTime}>{s.durationMs}ms</span>
                    <span className={styles.traceDetail}>{s.detail ?? s.status}</span>
                  </div>
                ))}
              </div>
            </details>
          )}

          <div
            className={
              (task.docId && onOpenDoc) || canOpenBrowser ? styles.actionsSplit : styles.actions
            }
          >
            {((task.docId && onOpenDoc) || (canOpenBrowser && onOpenBrowser)) && (
              <div className={styles.actionGroup}>
                {task.docId && onOpenDoc && (
                  <Button icon={FileTextIcon} onClick={() => onOpenDoc(task.docId!)}>
                    返回原文档
                  </Button>
                )}
                {canOpenBrowser && onOpenBrowser && (
                  <Button icon={GlobeIcon} onClick={() => onOpenBrowser(task.url)}>
                    内置浏览器登录/验证
                  </Button>
                )}
              </div>
            )}
            <div className={styles.actionGroup}>
              {longVideo && (
                <Button
                  variant="primary"
                  busy={busy}
                  onClick={() => void verify('confirm_duration')}
                >
                  确认继续采集
                </Button>
              )}
              {tone === 'waiting' &&
                !longVideo &&
                !expired &&
                (expires ? (
                  <VerificationActions task={task} onVerify={props.onVerify} />
                ) : (
                  <Button
                    variant="primary"
                    icon={GlobeIcon}
                    busy={busy}
                    onClick={() => void verify('takeover')}
                  >
                    去验证接管
                  </Button>
                ))}
              {task.status === 'failed' ? (
                <>
                  {articleFailed && trace && (
                    <Button icon={FolderOpenIcon} onClick={() => void openFolder()}>
                      打开现场记录
                    </Button>
                  )}
                  <Button icon={TrashIcon} onClick={() => onDismiss(task.id)}>
                    移除任务
                  </Button>
                  {!analysis && (
                    <Button
                      variant="primary"
                      icon={ArrowCounterClockwiseIcon}
                      onClick={() => onRetry(task.id)}
                    >
                      {repairFailed ? '重试补抓图片' : '重新采集'}
                    </Button>
                  )}
                </>
              ) : (
                <Button icon={XCircleIcon} onClick={() => onCancel(task.id)}>
                  {analysis ? '中止处理' : '取消采集'}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
