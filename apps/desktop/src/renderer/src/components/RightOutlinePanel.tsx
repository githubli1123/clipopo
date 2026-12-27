import { FolderOpen, X } from 'lucide-react';
import type { JSX } from 'react';
import { syncBadgeText } from './sync-status.js';
import type { DesktopDocDto } from '../../../shared/ipc.js';
import { useTargetDiagnosticTrace } from '../hooks/useDiagnostics.js';
import { extractHeadingsFromMarkdown } from '../markdown-codec/index.js';

interface RightOutlinePanelProps {
  readonly doc: DesktopDocDto | null;
  readonly width?: number;
  readonly overlay?: boolean;
  readonly onClose: () => void;
}

export function RightOutlinePanel({
  doc,
  width = 280,
  overlay = false,
  onClose,
}: RightOutlinePanelProps): JSX.Element {
  const headings = doc ? extractHeadingsFromMarkdown(doc.contentMd) : [];
  const isClipDoc = doc?.kind === 'article_clip' || doc?.kind === 'video_note';
  const { trace, openFolder } = useTargetDiagnosticTrace({
    documentId: isClipDoc ? doc.id : null,
    enabled: Boolean(isClipDoc),
  });

  return (
    <aside className="right-panel" data-overlay={overlay || undefined} style={{ width }}>
      <div className="sidebar-head">
        <span style={{ fontSize: 12, fontWeight: 700 }}>文档大纲与同步信息</span>
        <button type="button" className="icon-btn" onClick={onClose} title="关闭面板">
          <X size={15} />
        </button>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 14, fontSize: 12 }}>
        {!doc ? (
          <div style={{ color: 'var(--muted)' }}>未选择文档</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>章节目录</div>
              {headings.length === 0 ? (
                <div style={{ color: 'var(--muted)' }}>当前文档无章节标题</div>
              ) : (
                headings.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    className="menu-item"
                    style={{ paddingLeft: h.level === 3 ? 20 : 8 }}
                    onClick={() => {
                      const el = document.getElementById(h.id);
                      if (el) el.scrollIntoView({ block: 'start' });
                    }}
                  >
                    <span
                      style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {h.text}
                    </span>
                  </button>
                ))
              )}
            </div>

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>同步状态详情</div>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: 10,
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  color: 'var(--muted)',
                }}
              >
                <div>状态：{syncBadgeText(doc).label}</div>
                <div>云端版本：v{doc.baseVersion}</div>
                <div>字数：{doc.wordCount}</div>
                <div>CAS 资产：{doc.assetHashes.length} 项</div>
                {doc.assetHashes.map((h) => (
                  <div
                    key={h}
                    style={{
                      fontFamily: 'ui-monospace, monospace',
                      fontSize: 11,
                      color: 'var(--text)',
                    }}
                  >
                    blob://{h.slice(0, 12)}...
                  </div>
                ))}
              </div>
            </div>

            {trace && (
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 8,
                  }}
                >
                  <span style={{ fontWeight: 600 }}>采集过程记录</span>
                  <button
                    type="button"
                    className="pill-btn"
                    style={{ padding: '2px 8px', fontSize: 11 }}
                    onClick={() => void openFolder()}
                  >
                    <FolderOpen size={11} />
                    <span>打开现场目录</span>
                  </button>
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: 10,
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                    color: 'var(--muted)',
                  }}
                >
                  <div>
                    结果：
                    <strong
                      style={{
                        color:
                          trace.outcome === 'ok'
                            ? 'var(--text)'
                            : trace.outcome === 'degraded'
                              ? 'var(--warning)'
                              : 'var(--danger)',
                      }}
                    >
                      {trace.outcome === 'ok'
                        ? '正常'
                        : trace.outcome === 'degraded'
                          ? '降级完成'
                          : trace.outcome}
                    </strong>
                    （耗时 {trace.totalDurationMs} ms）
                  </div>
                  {trace.degradedReasons.length > 0 && (
                    <div>降级原因：{trace.degradedReasons.join('、')}</div>
                  )}
                  {trace.mediaFailures.length > 0 && (
                    <div>媒体失败：{trace.mediaFailures.length} 项</div>
                  )}
                  {trace.steps.length > 0 && (
                    <details>
                      <summary style={{ cursor: 'pointer', color: 'var(--text)' }}>
                        展开步骤时间轴（{trace.steps.length} 步）
                      </summary>
                      <div
                        style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}
                      >
                        {trace.steps.map((s, idx) => (
                          <div key={`${s.startedAt}-${String(idx)}`} style={{ fontSize: 11 }}>
                            <code>{s.step}</code> ({s.durationMs}ms)
                            {s.detail ? ` — ${s.detail}` : ''}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
