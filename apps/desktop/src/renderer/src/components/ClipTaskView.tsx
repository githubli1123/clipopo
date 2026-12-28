import {
  ArrowCounterClockwiseIcon,
  ArticleIcon,
  ClockIcon,
  CopyIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeIcon,
  SpinnerGapIcon,
  TrashIcon,
  WarningIcon,
  XCircleIcon,
} from '@phosphor-icons/react';
import type { JSX } from 'react';
import type { ClipTaskDto, ClipTaskStage } from '../../../shared/ipc.js';
import { useTargetDiagnosticTrace } from '../hooks/useDiagnostics.js';
import { domainLabelFromUrl, isSafeHttpUrl } from '../utils/markdown.js';
import { Button, IconButton } from './ui/index.js';
import styles from './TaskView.module.css';

interface ClipTaskViewProps {
  readonly task: ClipTaskDto;
  readonly onCancel: (taskId: string) => void;
  readonly onRetry: (taskId: string) => void;
  readonly onDismiss: (taskId: string) => void;
  readonly onCopyUrl: (url: string) => void;
  readonly onOpenDoc?: (docId: string) => void;
  readonly onOpenBrowser?: (url: string) => void;
}

const STAGE_STEPS: readonly { readonly id: ClipTaskStage; readonly label: string }[] = [
  { id: 'queued', label: '排队等待' },
  { id: 'loading', label: '加载页面' },
  { id: 'extracting', label: '提取正文' },
  { id: 'archiving', label: '归档媒体' },
];

function stageIndex(stage: ClipTaskStage): number {
  if (stage === 'waiting_user') return 1;
  const idx = STAGE_STEPS.findIndex((s) => s.id === stage);
  return idx === -1 ? 0 : idx;
}

function statusBadgeLabel(task: ClipTaskDto): string {
  if (task.status === 'failed') return '采集失败';
  if (task.status === 'queued') {
    return task.queuePosition > 0 ? `排队中 · 第 ${String(task.queuePosition)} 位` : '排队中';
  }
  if (task.stage === 'waiting_user') return '等待人工验证';
  return '采集中';
}

export function ClipTaskView(props: ClipTaskViewProps): JSX.Element {
  const { task, onCancel, onRetry, onDismiss, onCopyUrl, onOpenDoc, onOpenBrowser } = props;
  const domain = domainLabelFromUrl(task.url, 'article_clip');
  const activeIdx = stageIndex(task.stage);
  const canOpenBrowser =
    task.status === 'failed' && Boolean(onOpenBrowser) && isSafeHttpUrl(task.url);
  const { trace, openFolder } = useTargetDiagnosticTrace({
    taskId: task.id,
    enabled: task.status === 'failed',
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
              <ArticleIcon size={16} aria-hidden="true" />
              <span>{task.siteLabel ?? domain.label}</span>
            </div>
            <span className={styles.statusPill} data-tone={tone}>
              {task.status === 'running' && task.stage !== 'waiting_user' && (
                <SpinnerGapIcon size={14} className={styles.spin} aria-hidden="true" />
              )}
              {task.status === 'queued' && <ClockIcon size={14} aria-hidden="true" />}
              {task.status === 'failed' && <WarningIcon size={14} aria-hidden="true" />}
              <span>{statusBadgeLabel(task)}</span>
            </span>
          </div>

          <h1 className={styles.title}>{task.displayTitle}</h1>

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

          <div className={styles.steps}>
            {STAGE_STEPS.map((step, idx) => {
              const stepState =
                task.status === 'failed'
                  ? idx < activeIdx
                    ? 'done'
                    : idx === activeIdx
                      ? 'failed'
                      : 'pending'
                  : idx < activeIdx
                    ? 'done'
                    : idx === activeIdx
                      ? 'active'
                      : 'pending';
              return (
                <div key={step.id} className={styles.step} data-state={stepState}>
                  <span className={styles.stepDot} aria-hidden="true" />
                  <span>{step.label}</span>
                </div>
              );
            })}
          </div>

          <div
            className={styles.messageBox}
            data-tone={tone}
            role={tone === 'failed' ? 'alert' : 'status'}
          >
            <span>{task.status === 'failed' ? (task.error ?? task.message) : task.message}</span>
          </div>

          {task.status === 'failed' && trace && trace.steps.length > 0 && (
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
              {task.status === 'failed' ? (
                <>
                  <Button icon={FolderOpenIcon} onClick={() => void openFolder()}>
                    打开现场记录
                  </Button>
                  <Button icon={TrashIcon} onClick={() => onDismiss(task.id)}>
                    移除任务
                  </Button>
                  <Button
                    variant="primary"
                    icon={ArrowCounterClockwiseIcon}
                    onClick={() => onRetry(task.id)}
                  >
                    重新采集
                  </Button>
                </>
              ) : (
                <Button icon={XCircleIcon} onClick={() => onCancel(task.id)}>
                  取消采集
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
