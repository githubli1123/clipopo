import {
  ArrowCounterClockwiseIcon,
  ClockIcon,
  ShieldWarningIcon,
  SpinnerGapIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { ClipTaskDto, VideoJobDto } from '../../../shared/ipc.js';
import { waitingTaskLabel } from '../utils/reparse.js';
import { documentKinds, sourceHost } from './document-kind.js';
import { useSidebarPreview } from './SidebarPreview.js';
import { IconButton } from './ui/index.js';
import styles from './SidebarDocRow.module.css';

type Task = ClipTaskDto | VideoJobDto;
interface Props {
  task: Task;
  active: boolean;
  hoverPreview: boolean;
  onSelect: (id: string) => void;
  onRetry?: ((id: string) => void) | undefined;
  onCancel?: ((id: string) => void) | undefined;
  onDismiss?: ((id: string) => void) | undefined;
}

const stages: Record<Task['stage'], string> = {
  queued: '正在排队',
  processing_ai: '云端分析中',
  loading: '正在采集',
  waiting_user: '等待验证',
  extracting: '正在提取内容',
  archiving: '正在归档',
  probing: '正在读取媒体信息',
  subtitles: '正在提取字幕',
  downloading: '正在下载',
  screenshotting: '正在提取关键帧',
};

function taskStatus(task: Task) {
  if (task.status === 'failed')
    return {
      icon: WarningIcon,
      tone: 'failed',
      text: 'credits' in task && task.credits ? '云端处理失败' : '采集失败',
    };
  if (task.status === 'queued')
    return {
      icon: ClockIcon,
      tone: 'queued',
      text:
        'queuePosition' in task && task.queuePosition > 0
          ? '正在排队 · 第 ' + String(task.queuePosition) + ' 项'
          : '正在排队',
    };
  if (task.stage === 'waiting_user')
    return {
      icon: ShieldWarningIcon,
      tone: 'waiting',
      text: waitingTaskLabel(task),
    };
  return { icon: SpinnerGapIcon, tone: 'running', text: stages[task.stage] };
}

export function SidebarTaskRow({
  task,
  active,
  hoverPreview,
  onSelect,
  onCancel,
  onRetry,
  onDismiss,
}: Props) {
  const video = 'sourceLabel' in task;
  const { icon: Kind, label } =
    documentKinds[video || task.video || task.credits ? 'video_note' : 'article_clip'];
  const source = video
    ? sourceHost(task.sourceLabel) || (task.sourceKind === 'local_file' ? '本地文件' : '')
    : sourceHost(task.url);
  const { icon: Status, tone, text } = taskStatus(task);
  const failed = tone === 'failed';
  const detail = failed ? task.error || task.message : task.message;
  const title = task.displayTitle;
  const preview = useSidebarPreview(hoverPreview, false, title, [
    [Kind, '来源', [label, source].filter(Boolean).join(' · ')],
    [
      Status,
      '状态',
      [text, detail !== text && (!video || tone !== 'queued') ? detail : '']
        .filter(Boolean)
        .join(' · '),
    ],
  ]);
  const action = failed ? onDismiss : onCancel;
  return (
    <>
      <div
        {...preview.rowProps}
        className={styles.row}
        data-active={active || undefined}
        data-tone={tone}
      >
        <button
          {...preview.buttonProps}
          type="button"
          className={styles.rowMain}
          aria-current={active ? 'page' : undefined}
          aria-label={title + '，' + text}
          onClick={() => {
            preview.hide();
            onSelect(task.id);
          }}
        >
          <Kind className={styles.icon} size={16} aria-hidden="true" />
          <span className={styles.title}>{title}</span>
        </button>
        <div className={styles.trailing}>
          {failed && onRetry && (
            <IconButton
              icon={ArrowCounterClockwiseIcon}
              size="small"
              label={'重试「' + title + '」'}
              onClick={() => {
                preview.hide();
                onRetry(task.id);
              }}
            />
          )}
          <span className={styles.status} data-action={!!action}>
            <Status size={14} aria-hidden="true" />
          </span>
          {action && (
            <div className={styles.taskAction}>
              <IconButton
                icon={XIcon}
                size="small"
                label={
                  (failed ? '移除' : !video && task.credits ? '中止处理' : '取消') +
                  '「' +
                  title +
                  '」'
                }
                onClick={() => {
                  preview.hide();
                  action(task.id);
                }}
              />
            </div>
          )}
        </div>
      </div>
      {preview.card}
    </>
  );
}
