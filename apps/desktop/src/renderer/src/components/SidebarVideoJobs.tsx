import { Film, RotateCcw, X } from 'lucide-react';
import type { JSX } from 'react';
import type { VideoJobDto, VideoJobStage } from '../../../shared/ipc.js';
import { IconButton } from './ui/index.js';
import styles from './SidebarVideoJobs.module.css';

interface SidebarVideoJobsProps {
  readonly jobs: readonly VideoJobDto[];
  readonly activeJobId: string | null;
  readonly onSelectJob: (jobId: string) => void;
  readonly onCancelJob: (jobId: string) => void;
  readonly onRetryJob: (jobId: string) => void;
  readonly onDismissJob: (jobId: string) => void;
}

function stageLabel(stage: VideoJobStage): string {
  switch (stage) {
    case 'queued':
      return '排队';
    case 'probing':
      return '探测';
    case 'subtitles':
      return '字幕';
    case 'downloading':
      return '下载';
    case 'transcribing':
      return '转写';
    case 'summarizing':
      return '总结';
    case 'screenshotting':
      return '抽帧';
    case 'archiving':
      return '归档';
    case 'extracting':
      return '提取';
  }
}

export function SidebarVideoJobs(props: SidebarVideoJobsProps): JSX.Element | null {
  const { jobs, activeJobId, onSelectJob, onCancelJob, onRetryJob, onDismissJob } = props;
  if (jobs.length === 0) return null;

  return (
    <>
      {jobs.map((job) => {
        const isFailed = job.status === 'failed';
        const isRunning = job.status === 'running';
        const isActive = job.id === activeJobId;
        const tone = isFailed ? 'failed' : isRunning ? 'running' : 'queued';
        const label = isFailed ? '失败' : stageLabel(job.stage);

        return (
          <div
            key={`video-${job.id}`}
            role="button"
            tabIndex={0}
            className={styles.row}
            data-active={isActive || undefined}
            title={job.message}
            onClick={() => onSelectJob(job.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectJob(job.id);
              }
            }}
          >
            <div className={styles.main}>
              <span className={styles.icon}>
                <Film size={11} aria-hidden="true" />
              </span>
              <div className={styles.texts}>
                <span className={styles.title}>{job.displayTitle}</span>
                {(isRunning || isFailed) && job.message ? (
                  <span className={styles.sub} data-tone={tone}>
                    {job.message}
                  </span>
                ) : null}
              </div>
            </div>
            <div className={styles.trailing}>
              <span className={styles.tag}>{label}</span>
              <span className={styles.dot} data-tone={tone} aria-hidden="true" />
              {isFailed ? (
                <>
                  <IconButton
                    size="small"
                    icon={RotateCcw}
                    label="重试"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRetryJob(job.id);
                    }}
                  />
                  <IconButton
                    size="small"
                    icon={X}
                    label="移除"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDismissJob(job.id);
                    }}
                  />
                </>
              ) : (
                <IconButton
                  size="small"
                  icon={X}
                  label="取消"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCancelJob(job.id);
                  }}
                />
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}
