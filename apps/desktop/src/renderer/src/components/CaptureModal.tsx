import type { SyncPolicy } from '@clipopo/shared';
import { X } from 'lucide-react';
import { useState, type FormEvent, type JSX } from 'react';
import type { ClipStartInput, DocsCreateNoteInput } from '../../../shared/ipc.js';

interface CaptureModalProps {
  readonly clipping: boolean;
  readonly onClose: () => void;
  readonly onClipUrl: (input: ClipStartInput) => Promise<boolean>;
  readonly onCreateNote: (input: DocsCreateNoteInput) => Promise<boolean>;
}

export function CaptureModal(props: CaptureModalProps): JSX.Element {
  const { clipping, onClose, onClipUrl, onCreateNote } = props;
  const [tab, setTab] = useState<'clip' | 'note'>('clip');
  const [url, setUrl] = useState('');
  const [noteTitle, setNoteTitle] = useState('');
  const [syncPolicy, setSyncPolicy] = useState<SyncPolicy>('inherit');

  async function handleClipSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!url.trim()) return;
    const ok = await onClipUrl({ url: url.trim(), syncPolicy });
    if (ok) onClose();
  }

  async function handleNoteSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!noteTitle.trim()) return;
    const ok = await onCreateNote({
      title: noteTitle.trim(),
      contentMd: `# ${noteTitle.trim()}\n\n在此开始记录你的想法...`,
      tags: [],
      syncPolicy,
    });
    if (ok) onClose();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="sidebar-head">
          <span style={{ fontWeight: 700, fontSize: 13 }}>快捷采集与新建</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="segmented-tabs" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <button
              type="button"
              className={`segmented-tab ${tab === 'clip' ? 'active' : ''}`}
              onClick={() => setTab('clip')}
            >
              网页剪藏
            </button>
            <button
              type="button"
              className={`segmented-tab ${tab === 'note' ? 'active' : ''}`}
              onClick={() => setTab('note')}
            >
              新建空白笔记
            </button>
          </div>

          {tab === 'clip' ? (
            <form
              onSubmit={(e) => void handleClipSubmit(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontWeight: 600 }}>网页 URL</span>
                <input
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://zhuanlan.zhihu.com/p/..."
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                    outline: 'none',
                  }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontWeight: 600 }}>同步策略</span>
                <select
                  value={syncPolicy}
                  onChange={(e) => setSyncPolicy(e.target.value as SyncPolicy)}
                  style={{
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                  }}
                >
                  <option value="inherit">跟随全局默认</option>
                  <option value="cloud_sync">云同步 (cloud_sync)</option>
                  <option value="local_only">仅本地 (local_only · 本地清洗)</option>
                </select>
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
                <button type="button" className="pill-btn" onClick={onClose}>
                  取消
                </button>
                <button type="submit" className="primary-btn" disabled={clipping}>
                  {clipping ? '正在采集与清洗...' : '开始采集'}
                </button>
              </div>
            </form>
          ) : (
            <form
              onSubmit={(e) => void handleNoteSubmit(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontWeight: 600 }}>笔记标题</span>
                <input
                  type="text"
                  required
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="例如：架构设计思考"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                    outline: 'none',
                  }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontWeight: 600 }}>同步策略</span>
                <select
                  value={syncPolicy}
                  onChange={(e) => setSyncPolicy(e.target.value as SyncPolicy)}
                  style={{
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                  }}
                >
                  <option value="inherit">跟随全局默认</option>
                  <option value="cloud_sync">云同步 (cloud_sync)</option>
                  <option value="local_only">仅本地 (local_only)</option>
                </select>
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
                <button type="button" className="pill-btn" onClick={onClose}>
                  取消
                </button>
                <button type="submit" className="primary-btn">
                  创建笔记
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
