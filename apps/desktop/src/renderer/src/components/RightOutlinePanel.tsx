import { X } from 'lucide-react';
import type { JSX } from 'react';
import type { DesktopDocDto } from '../../../shared/ipc.js';
import { extractHeadingsFromMarkdown } from '../markdown-codec/index.js';

interface RightOutlinePanelProps {
  readonly doc: DesktopDocDto | null;
  readonly onClose: () => void;
}

export function RightOutlinePanel({ doc, onClose }: RightOutlinePanelProps): JSX.Element {
  const headings = doc ? extractHeadingsFromMarkdown(doc.contentMd) : [];

  return (
    <aside className="right-panel">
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
                      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
                <div>策略：{doc.syncPolicy}</div>
                <div>状态：{doc.syncStatus}</div>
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
          </div>
        )}
      </div>
    </aside>
  );
}
