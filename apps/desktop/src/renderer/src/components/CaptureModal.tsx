import { extractHttpUrlFromInput, type SyncPolicy } from '@clipopo/shared';
import { X } from 'lucide-react';
import { useState, type FormEvent, type JSX } from 'react';
import type { ClipStartInput, DocsCreateNoteInput } from '../../../shared/ipc.js';
import { useClipProgress } from '../hooks/useClipProgress.js';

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
  const [urlError, setUrlError] = useState<string | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [syncPolicy, setSyncPolicy] = useState<SyncPolicy>('inherit');
  const progress = useClipProgress(clipping);

  async function handleClipSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    const extracted = extractHttpUrlFromInput(url);
    if (!extracted) {
      setUrlError('未识别到有效的 http/https 链接，请粘贴网页 URL 或包含链接的分享文案');
      return;
    }
    setUrlError(null);
    setCanceling(false);
    const ok = await onClipUrl({ url: extracted, syncPolicy });
    if (ok) onClose();
  }

  async function handleCancelClip(): Promise<void> {
    setCanceling(true);
    await window.clipopoBridge?.cancelClip?.().catch(() => undefined);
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
    <div className="modal-backdrop" onClick={clipping ? undefined : onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="sidebar-head">
          <span style={{ fontWeight: 700, fontSize: 13 }}>快捷采集与新建</span>
          <button type="button" className="icon-btn" disabled={clipping} onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="segmented-tabs" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <button
              type="button"
              className={`segmented-tab ${tab === 'clip' ? 'active' : ''}`}
              disabled={clipping}
              onClick={() => setTab('clip')}
            >
              网页剪藏
            </button>
            <button
              type="button"
              className={`segmented-tab ${tab === 'note' ? 'active' : ''}`}
              disabled={clipping}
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
                <span style={{ fontWeight: 600 }}>网页 URL 或分享文案</span>
                <input
                  type="text"
                  required
                  disabled={clipping}
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    if (urlError) setUrlError(null);
                  }}
                  placeholder="粘贴网页链接，或直接粘贴小红书/知乎/公众号分享文案..."
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                    outline: 'none',
                  }}
                />
              </label>

              {urlError && <div style={{ color: '#d93025', fontSize: 12 }}>{urlError}</div>}

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontWeight: 600 }}>同步策略</span>
                <select
                  value={syncPolicy}
                  disabled={clipping}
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

              {clipping && (
                <div
                  className={`capture-progress-box ${
                    progress?.stage === 'waiting_user' ? 'waiting-user' : ''
                  }`}
                >
                  <span className="prose-media-badge">
                    {progress?.stage === 'waiting_user'
                      ? '等待交互'
                      : progress?.stage === 'extracting'
                        ? '提取内容'
                        : progress?.stage === 'archiving'
                          ? '归档媒体'
                          : '加载页面'}
                  </span>
                  <span style={{ flex: 1, lineHeight: 1.45 }}>
                    {canceling
                      ? '正在取消当前采集...'
                      : (progress?.message ?? '正在打开页面并等待正文就绪...')}
                  </span>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
                {clipping ? (
                  <button
                    type="button"
                    className="pill-btn"
                    disabled={canceling}
                    onClick={() => void handleCancelClip()}
                  >
                    {canceling ? '取消中...' : '取消采集'}
                  </button>
                ) : (
                  <button type="button" className="pill-btn" onClick={onClose}>
                    取消
                  </button>
                )}
                <button type="submit" className="primary-btn" disabled={clipping}>
                  {clipping ? '采集中...' : '开始采集'}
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
