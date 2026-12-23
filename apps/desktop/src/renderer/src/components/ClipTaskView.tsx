import {
  AlertTriangle,
  Clock,
  Copy,
  FolderOpen,
  Loader2,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { JSX } from 'react';
import type { ClipTaskDto, ClipTaskStage } from '../../../shared/ipc.js';
import { useTargetDiagnosticTrace } from '../hooks/useDiagnostics.js';
import { domainLabelFromUrl } from '../utils/markdown.js';

interface ClipTaskViewProps {
  readonly task: ClipTaskDto;
  readonly onCancel: (taskId: string) => void;
  readonly onRetry: (taskId: string) => void;
  readonly onDismiss: (taskId: string) => void;
  readonly onCopyUrl: (url: string) => void;
}

const STAGE_STEPS: readonly { readonly id: ClipTaskStage; readonly label: string }[] = [
  { id: 'queued', label: '排队等待' },
  { id: 'loading', label: '加载页面' },
  { id: 'extracting', label: '提取正文' },
  { id: 'archiving', label: '归档媒体' },
];

function stageIndex(stage: ClipTaskStage): number {
  if (stage === 'waiting_user') {
    return 1;
  }
  const idx = STAGE_STEPS.findIndex((s) => s.id === stage);
  return idx === -1 ? 0 : idx;
}

function statusBadgeLabel(task: ClipTaskDto): string {
  if (task.status === 'failed') {
    return '采集失败';
  }
  if (task.status === 'queued') {
    return task.queuePosition > 0 ? `排队中 · 第 ${String(task.queuePosition)} 位` : '排队中';
  }
  if (task.stage === 'waiting_user') {
    return '等待人工验证';
  }
  return '采集中';
}

function syncPolicyLabel(policy: ClipTaskDto['syncPolicy']): string {
  if (policy === 'local_only') return '仅本地 (local_only)';
  if (policy === 'cloud_sync') return '云同步 (cloud_sync)';
  return '跟随全局默认';
}

export function ClipTaskView(props: ClipTaskViewProps): JSX.Element {
  const { task, onCancel, onRetry, onDismiss, onCopyUrl } = props;
  const domain = domainLabelFromUrl(task.url, 'article_clip');
  const activeIdx = stageIndex(task.stage);
  const { trace, openFolder } = useTargetDiagnosticTrace({
    taskId: task.id,
    enabled: task.status === 'failed',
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
              <span className="domain-badge">{domain.badge}</span>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                {task.siteLabel ?? domain.label}
              </span>
            </div>
            <span
              className={`clip-task-status-pill ${
                task.status === 'failed'
                  ? 'failed'
                  : task.stage === 'waiting_user'
                    ? 'waiting'
                    : task.status === 'running'
                      ? 'running'
                      : 'queued'
              }`}
            >
              {task.status === 'running' && task.stage !== 'waiting_user' && (
                <Loader2 size={12} className="spin-icon" />
              )}
              {task.status === 'queued' && <Clock size={12} />}
              {task.status === 'failed' && <AlertTriangle size={12} />}
              <span>{statusBadgeLabel(task)}</span>
            </span>
          </div>

          <h1 style={{ fontSize: 22, fontWeight: 700, lineHeight: 1.35, margin: '4px 0 0' }}>
            {task.displayTitle}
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
              title={task.url}
            >
              {task.url}
            </span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => onCopyUrl(task.url)}
              title="复制来源链接"
            >
              <Copy size={13} />
            </button>
          </div>

          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            同步策略：{syncPolicyLabel(task.syncPolicy)}
          </div>

          <div className="clip-stage-steps">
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
                <div key={step.id} className={`clip-stage-step ${stepState}`}>
                  <span className="clip-stage-dot" />
                  <span>{step.label}</span>
                </div>
              );
            })}
          </div>

          <div
            className={`capture-progress-box ${
              task.status === 'failed'
                ? 'failed'
                : task.stage === 'waiting_user'
                  ? 'waiting-user'
                  : ''
            }`}
          >
            <span style={{ flex: 1, lineHeight: 1.55 }}>
              {task.status === 'failed' ? (task.error ?? task.message) : task.message}
            </span>
          </div>

          {task.status === 'failed' && trace && trace.steps.length > 0 && (
            <details
              style={{
                border: '1px solid var(--border)',
                borderRadius: 8,
                background: 'var(--surface)',
                padding: '8px 12px',
                fontSize: 12,
              }}
            >
              <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--muted)' }}>
                查看采集步骤记录（{trace.steps.length} 步，总耗时 {trace.totalDurationMs} ms）
              </summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 8 }}>
                {trace.steps.map((s, idx) => (
                  <div
                    key={`${s.startedAt}-${String(idx)}`}
                    style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}
                  >
                    <span className="profile-badge">{s.step}</span>
                    <span style={{ color: 'var(--muted)', fontSize: 11 }}>{s.durationMs}ms</span>
                    <span style={{ flex: 1, wordBreak: 'break-word' }}>{s.detail ?? s.status}</span>
                  </div>
                ))}
              </div>
            </details>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
            {task.status === 'failed' ? (
              <>
                <button type="button" className="pill-btn" onClick={() => void openFolder()}>
                  <FolderOpen size={13} />
                  <span>打开现场记录</span>
                </button>
                <button type="button" className="pill-btn" onClick={() => onDismiss(task.id)}>
                  <Trash2 size={13} />
                  <span>移除任务</span>
                </button>
                <button type="button" className="primary-btn" onClick={() => onRetry(task.id)}>
                  <RotateCcw size={13} />
                  <span>重新采集</span>
                </button>
              </>
            ) : (
              <button type="button" className="pill-btn" onClick={() => onCancel(task.id)}>
                <XCircle size={13} />
                <span>取消采集</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
