import { Film, RotateCcw, X } from 'lucide-react';
import type { JSX } from 'react';
import type { VideoJobDto, VideoJobStage } from '../../../shared/ipc.js';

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
  if (jobs.length === 0) {
    return null;
  }

  return (
    <>
      {jobs.map((job) => {
        const isFailed = job.status === 'failed';
        const isRunning = job.status === 'running';
        const isActive = job.id === activeJobId;
        const dotColor = isFailed ? 'var(--danger)' : isRunning ? 'var(--accent)' : 'var(--muted)';
        const label = isFailed ? '失败' : stageLabel(job.stage);

        return (
          <div
            key={`video-${job.id}`}
            role="button"
            tabIndex={0}
            className={`doc-item sidebar-video-job ${isActive ? 'active' : ''}`}
            title={job.message}
            onClick={() => onSelectJob(job.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectJob(job.id);
              }
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
              <span className="domain-badge">
                <Film size={11} />
              </span>
              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
                <span
                  style={{
                    fontSize: 12,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {job.displayTitle}
                </span>
                {(isRunning || isFailed) && job.message ? (
                  <span
                    style={{
                      fontSize: 11,
                      lineHeight: 1.3,
                      color: isFailed ? 'var(--danger)' : 'var(--muted)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {job.message}
                  </span>
                ) : null}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              <span className="task-item-tag">{label}</span>
              <span
                className={`status-dot ${isRunning ? 'pulsing' : ''}`}
                style={{ background: dotColor }}
              />
              {isFailed ? (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    title="重试"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRetryJob(job.id);
                    }}
                  >
                    <RotateCcw size={11} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="移除"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDismissJob(job.id);
                    }}
                  >
                    <X size={11} />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="icon-btn"
                  title="取消"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCancelJob(job.id);
                  }}
                >
                  <X size={11} />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}
