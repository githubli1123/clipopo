import {
  ArrowCounterClockwiseIcon,
  ClockIcon,
  CopyIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeIcon,
  SpinnerGapIcon,
  TrashIcon,
  VideoIcon,
  WarningIcon,
  XCircleIcon,
} from '@phosphor-icons/react';
import type { JSX } from 'react';
import type { VideoJobDto, VideoJobStage } from '../../../shared/ipc.js';
import { useTargetDiagnosticTrace } from '../hooks/useDiagnostics.js';
import { Button, IconButton } from './ui/index.js';
import styles from './TaskView.module.css';

interface VideoJobViewProps {
  readonly job: VideoJobDto;
  readonly onCancel: (jobId: string) => void;
  readonly onRetry: (jobId: string) => void;
  readonly onDismiss: (jobId: string) => void;
  readonly onCopySource: (text: string) => void;
  readonly onOpenDoc?: (docId: string) => void;
  readonly onOpenBrowser?: (url: string) => void;
}

interface StageStepDef {
  readonly label: string;
  readonly stages: readonly VideoJobStage[];
}

function sourceKindLabel(job: VideoJobDto): string {
  switch (job.sourceKind) {
    case 'local_file':
      return '本地视频导入';
    case 'url':
      return '视频链接解析';
    case 'embedded_backfill':
      return '内嵌视频回填';
    case 'regenerate_note':
      return job.reparseMode === 'full_reparse' ? '完整重新解析视频' : '重新生成 AI 笔记';
  }
}

function stepsForKind(kind: VideoJobDto['sourceKind']): readonly StageStepDef[] {
  switch (kind) {
    case 'regenerate_note':
      return [
        { label: '排队等待', stages: ['queued'] },
        { label: '探测与字幕', stages: ['probing', 'subtitles', 'extracting'] },
        { label: '语音转写', stages: ['transcribing'] },
        { label: 'AI 总结', stages: ['summarizing'] },
        { label: '关键帧抽帧', stages: ['screenshotting', 'archiving'] },
      ];
    case 'local_file':
      return [
        { label: '排队等待', stages: ['queued'] },
        { label: '探测与归档', stages: ['probing', 'archiving'] },
        { label: '字幕与转写', stages: ['subtitles', 'extracting', 'transcribing'] },
        { label: 'AI 总结', stages: ['summarizing'] },
        { label: '关键帧抽帧', stages: ['screenshotting'] },
      ];
    case 'url':
    case 'embedded_backfill':
      return [
        { label: '排队等待', stages: ['queued'] },
        { label: '探测元数据', stages: ['probing'] },
        { label: '字幕与音轨', stages: ['subtitles', 'downloading', 'extracting', 'transcribing'] },
        { label: 'AI 总结', stages: ['summarizing'] },
        { label: '抽帧与归档', stages: ['screenshotting', 'archiving'] },
      ];
  }
}

function activeStepIndex(steps: readonly StageStepDef[], stage: VideoJobStage): number {
  const idx = steps.findIndex((step) => step.stages.includes(stage));
  return idx === -1 ? 0 : idx;
}

function statusBadgeLabel(job: VideoJobDto): string {
  if (job.status === 'failed') return '任务失败';
  if (job.status === 'queued') {
    return job.queuePosition > 0 ? `排队中 · 第 ${String(job.queuePosition)} 位` : '排队中';
  }
  return '处理中';
}

export function VideoJobView(props: VideoJobViewProps): JSX.Element {
  const { job, onCancel, onRetry, onDismiss, onCopySource, onOpenDoc, onOpenBrowser } = props;
  const steps = stepsForKind(job.sourceKind);
  const activeIdx = activeStepIndex(steps, job.stage);
  const { docId } = job;
  const canOpenBrowser =
    job.status === 'failed' &&
    Boolean(onOpenBrowser) &&
    ((job.sourceKind === 'url' && job.sourceLabel.includes('.')) ||
      (job.sourceKind === 'regenerate_note' && /^https?:\/\//i.test(job.sourceLabel)));
  const { openFolder } = useTargetDiagnosticTrace({
    taskId: job.id,
    enabled: job.status === 'failed',
  });

  const tone = job.status === 'failed' ? 'failed' : job.status === 'running' ? 'running' : 'queued';

  return (
    <div className="canvas-scroll">
      <div className={`canvas-inner ${styles.wrap}`}>
        <div className={styles.card}>
          <div className={styles.head}>
            <div className={styles.sourceMeta}>
              <VideoIcon size={16} aria-hidden="true" />
              <span>{sourceKindLabel(job)}</span>
            </div>
            <span className={styles.statusPill} data-tone={tone}>
              {job.status === 'running' && (
                <SpinnerGapIcon size={14} className={styles.spin} aria-hidden="true" />
              )}
              {job.status === 'queued' && <ClockIcon size={14} aria-hidden="true" />}
              {job.status === 'failed' && <WarningIcon size={14} aria-hidden="true" />}
              <span>{statusBadgeLabel(job)}</span>
            </span>
          </div>

          <h1 className={styles.title}>{job.displayTitle}</h1>

          <div className={styles.urlBar}>
            <span className={styles.urlText} title={job.sourceLabel}>
              {job.sourceLabel}
            </span>
            <IconButton
              size="small"
              icon={CopyIcon}
              label="复制来源信息"
              onClick={() => onCopySource(job.sourceLabel)}
            />
          </div>

          <div className={styles.steps}>
            {steps.map((step, idx) => {
              const stepState =
                job.status === 'failed'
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
                <div key={step.label} className={styles.step} data-state={stepState}>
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
            <span>{job.status === 'failed' ? (job.error ?? job.message) : job.message}</span>
          </div>

          {job.steps.length > 0 && (
            <details className={styles.traceCard}>
              <summary className={styles.traceSummary}>执行轨迹</summary>
              {job.steps.map((entry, idx) => (
                <div key={`${entry.ts}-${String(idx)}`} className={styles.traceRow}>
                  <span className={styles.traceTime}>{entry.ts.slice(11, 19)}</span>
                  <span className={styles.traceBadge}>{entry.method}</span>
                  <span className={styles.traceDetail}>{entry.detail}</span>
                </div>
              ))}
            </details>
          )}

          <div className={docId && onOpenDoc ? styles.actionsSplit : styles.actions}>
            {(docId && onOpenDoc) || (canOpenBrowser && onOpenBrowser) ? (
              <div className={styles.actionGroup}>
                {docId && onOpenDoc && (
                  <Button icon={FileTextIcon} onClick={() => onOpenDoc(docId)}>
                    返回原文档
                  </Button>
                )}
                {canOpenBrowser && onOpenBrowser && (
                  <Button icon={GlobeIcon} onClick={() => onOpenBrowser(job.sourceLabel)}>
                    内置浏览器登录/验证
                  </Button>
                )}
              </div>
            ) : null}

            <div className={styles.actionGroup}>
              {job.status === 'failed' ? (
                <>
                  <Button icon={FolderOpenIcon} onClick={() => void openFolder()}>
                    打开现场记录
                  </Button>
                  <Button icon={TrashIcon} onClick={() => onDismiss(job.id)}>
                    移除任务
                  </Button>
                  <Button
                    variant="primary"
                    icon={ArrowCounterClockwiseIcon}
                    onClick={() => onRetry(job.id)}
                  >
                    重新运行
                  </Button>
                </>
              ) : (
                <Button icon={XCircleIcon} onClick={() => onCancel(job.id)}>
                  取消任务
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
