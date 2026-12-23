import {
  AlertTriangle,
  Clock,
  Copy,
  FileText,
  Film,
  FolderOpen,
  Globe,
  Loader2,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { JSX } from 'react';
import type { VideoJobDto, VideoJobStage } from '../../../shared/ipc.js';
import { useTargetDiagnosticTrace } from '../hooks/useDiagnostics.js';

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

function sourceKindLabel(kind: VideoJobDto['sourceKind']): string {
  switch (kind) {
    case 'local_file':
      return '本地视频导入';
    case 'url':
      return '视频链接解析';
    case 'embedded_backfill':
      return '内嵌视频回填';
    case 'regenerate_note':
      return '重新生成 AI 笔记';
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
  if (job.status === 'failed') {
    return '任务失败';
  }
  if (job.status === 'queued') {
    return job.queuePosition > 0 ? `排队中 · 第 ${String(job.queuePosition)} 位` : '排队中';
  }
  return '处理中';
}

function syncPolicyLabel(policy: VideoJobDto['syncPolicy']): string {
  if (policy === 'local_only') return '仅本地 (local_only)';
  if (policy === 'cloud_sync') return '云同步 (cloud_sync)';
  return '跟随全局默认';
}

export function VideoJobView(props: VideoJobViewProps): JSX.Element {
  const { job, onCancel, onRetry, onDismiss, onCopySource, onOpenDoc, onOpenBrowser } = props;
  const steps = stepsForKind(job.sourceKind);
  const activeIdx = activeStepIndex(steps, job.stage);
  const { docId } = job;
  const canOpenBrowser =
    job.status === 'failed' &&
    job.sourceKind === 'url' &&
    Boolean(onOpenBrowser) &&
    job.sourceLabel.includes('.');
  const { openFolder } = useTargetDiagnosticTrace({
    taskId: job.id,
    enabled: job.status === 'failed',
  });

  return (
    <div className="canvas-scroll">
      <div className="canvas-inner" style={{ paddingTop: 48 }}>
        <div className="clip-task-card">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span className="domain-badge">
                <Film size={12} />
              </span>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                {sourceKindLabel(job.sourceKind)}
              </span>
            </div>
            <span
              className={`clip-task-status-pill ${
                job.status === 'failed' ? 'failed' : job.status === 'running' ? 'running' : 'queued'
              }`}
            >
              {job.status === 'running' && <Loader2 size={12} className="spin-icon" />}
              {job.status === 'queued' && <Clock size={12} />}
              {job.status === 'failed' && <AlertTriangle size={12} />}
              <span>{statusBadgeLabel(job)}</span>
            </span>
          </div>

          <h1 style={{ fontSize: 22, fontWeight: 700, lineHeight: 1.35, margin: '4px 0 0' }}>
            {job.displayTitle}
          </h1>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 12,
              color: 'var(--muted)',
              padding: '8px 10px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
            }}
          >
            <span
              style={{
                flex: 1,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={job.sourceLabel}
            >
              {job.sourceLabel}
            </span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => onCopySource(job.sourceLabel)}
              title="复制来源信息"
            >
              <Copy size={13} />
            </button>
          </div>

          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            同步策略：{syncPolicyLabel(job.syncPolicy)}
          </div>

          <div className="clip-stage-steps">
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
                <div key={step.label} className={`clip-stage-step ${stepState}`}>
                  <span className="clip-stage-dot" />
                  <span>{step.label}</span>
                </div>
              );
            })}
          </div>

          <div className={`capture-progress-box ${job.status === 'failed' ? 'failed' : ''}`}>
            <span style={{ flex: 1, lineHeight: 1.55 }}>
              {job.status === 'failed' ? (job.error ?? job.message) : job.message}
            </span>
          </div>

          {job.steps.length > 0 && (
            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: 8,
                background: 'var(--surface)',
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)' }}>执行轨迹</div>
              {job.steps.map((entry, idx) => (
                <div
                  key={`${entry.ts}-${String(idx)}`}
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: 8,
                    fontSize: 12,
                    lineHeight: 1.45,
                  }}
                >
                  <span style={{ color: 'var(--muted)', fontFamily: 'monospace', fontSize: 11 }}>
                    {entry.ts.slice(11, 19)}
                  </span>
                  <span className="profile-badge">{entry.method}</span>
                  <span style={{ flex: 1, wordBreak: 'break-word' }}>{entry.detail}</span>
                </div>
              ))}
            </div>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: docId && onOpenDoc ? 'space-between' : 'flex-end',
              alignItems: 'center',
              gap: 8,
              paddingTop: 4,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {docId && onOpenDoc ? (
                <button type="button" className="pill-btn" onClick={() => onOpenDoc(docId)}>
                  <FileText size={13} />
                  <span>返回原文档</span>
                </button>
              ) : null}
              {canOpenBrowser && onOpenBrowser ? (
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => onOpenBrowser(job.sourceLabel)}
                >
                  <Globe size={13} />
                  <span>内置浏览器登录/验证</span>
                </button>
              ) : null}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {job.status === 'failed' ? (
                <>
                  <button type="button" className="pill-btn" onClick={() => void openFolder()}>
                    <FolderOpen size={13} />
                    <span>打开现场记录</span>
                  </button>
                  <button type="button" className="pill-btn" onClick={() => onDismiss(job.id)}>
                    <Trash2 size={13} />
                    <span>移除任务</span>
                  </button>
                  <button type="button" className="primary-btn" onClick={() => onRetry(job.id)}>
                    <RotateCcw size={13} />
                    <span>重新运行</span>
                  </button>
                </>
              ) : (
                <button type="button" className="pill-btn" onClick={() => onCancel(job.id)}>
                  <XCircle size={13} />
                  <span>取消任务</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
