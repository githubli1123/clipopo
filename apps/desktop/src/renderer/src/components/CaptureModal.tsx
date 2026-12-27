import { classifyClipUrl, type SyncPolicy } from '@clipopo/shared';
import { Film, X } from 'lucide-react';
import { useState, type FormEvent, type JSX } from 'react';
import { extractHttpUrlsFromBatchInput, type DocsCreateNoteInput } from '../../../shared/ipc.js';

interface CaptureModalProps {
  readonly activeTaskCount: number;
  readonly localOnly: boolean;
  readonly onClose: () => void;
  readonly onEnqueueClips: (urls: string[], syncPolicy: SyncPolicy) => Promise<boolean>;
  readonly onEnqueueVideoUrls: (urls: string[], syncPolicy: SyncPolicy) => Promise<boolean>;
  readonly onPickAndImportLocalVideos: (syncPolicy: SyncPolicy) => Promise<boolean>;
  readonly onCreateNote: (input: DocsCreateNoteInput) => Promise<boolean>;
}

export function CaptureModal(props: CaptureModalProps): JSX.Element {
  const {
    activeTaskCount,
    onClose,
    onEnqueueClips,
    onEnqueueVideoUrls,
    onPickAndImportLocalVideos,
    onCreateNote,
  } = props;
  const [tab, setTab] = useState<'clip' | 'video' | 'note'>('clip');
  const [urlInput, setUrlInput] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const syncPolicy = 'inherit';

  const detectedUrls = urlInput.trim() ? extractHttpUrlsFromBatchInput(urlInput) : [];
  const videoUrls = detectedUrls.filter((u) => classifyClipUrl(u).kind === 'video');
  const articleUrls = detectedUrls.filter((u) => classifyClipUrl(u).kind !== 'video');

  async function handleClipSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    const extracted = extractHttpUrlsFromBatchInput(urlInput);
    if (extracted.length === 0) {
      setUrlError('未识别到有效的 http/https 链接，请粘贴网页 URL 或包含链接的分享文案');
      return;
    }
    const targetVideos = extracted.filter((u) => classifyClipUrl(u).kind === 'video');
    const targetArticles = extracted.filter((u) => classifyClipUrl(u).kind !== 'video');
    setUrlError(null);
    setSubmitting(true);
    try {
      const results = await Promise.all([
        targetArticles.length > 0
          ? onEnqueueClips(targetArticles, syncPolicy)
          : Promise.resolve(false),
        targetVideos.length > 0
          ? onEnqueueVideoUrls(targetVideos, syncPolicy)
          : Promise.resolve(false),
      ]);
      if (results.some(Boolean)) {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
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
          <div className="segmented-tabs" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
            <button
              type="button"
              className={`segmented-tab ${tab === 'clip' ? 'active' : ''}`}
              onClick={() => setTab('clip')}
            >
              网页剪藏
            </button>
            <button
              type="button"
              className={`segmented-tab ${tab === 'video' ? 'active' : ''}`}
              onClick={() => setTab('video')}
            >
              导入视频
            </button>
            <button
              type="button"
              className={`segmented-tab ${tab === 'note' ? 'active' : ''}`}
              onClick={() => setTab('note')}
            >
              新建笔记
            </button>
          </div>

          {props.localOnly && <small>沿用此设备的旧设置，新内容仅保存在本机。</small>}
          {tab === 'clip' ? (
            <form
              onSubmit={(e) => void handleClipSubmit(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontWeight: 600 }}>网页 URL 或分享文案（支持多行批量）</span>
                <textarea
                  rows={4}
                  required
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    if (urlError) setUrlError(null);
                  }}
                  placeholder={
                    '粘贴网页链接、小红书/知乎/公众号分享文案，\n或每行一个链接一次加入后台队列...'
                  }
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                    outline: 'none',
                    resize: 'vertical',
                    lineHeight: 1.5,
                  }}
                />
                {detectedUrls.length > 0 && (
                  <span style={{ color: 'var(--muted)', fontSize: 11 }}>
                    {videoUrls.length > 0 && articleUrls.length > 0
                      ? `已识别 ${articleUrls.length} 条网页链接、${videoUrls.length} 条视频链接（自动走视频笔记流水线）`
                      : videoUrls.length > 0
                        ? `已识别 ${videoUrls.length} 条视频链接，将自动走视频笔记流水线`
                        : `已识别 ${articleUrls.length} 条有效链接，提交后立即关闭弹窗并在后台按顺序采集`}
                    {activeTaskCount > 0 ? `（当前队列已有 ${activeTaskCount} 项）` : ''}
                  </span>
                )}
              </label>

              {urlError && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{urlError}</div>}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
                <button type="button" className="pill-btn" onClick={onClose}>
                  取消
                </button>
                <button type="submit" className="primary-btn" disabled={submitting}>
                  {detectedUrls.length > 1 ? `加入队列 (${detectedUrls.length})` : '开始后台采集'}
                </button>
              </div>
            </form>
          ) : tab === 'video' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 }}>
              <div style={{ color: 'var(--muted)', lineHeight: 1.5 }}>
                选择本地视频或音频文件，保存到本机并生成笔记。
                {!props.localOnly && '登录后笔记、封面和不超过 25 MB 的媒体文件会同步到云端。'}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
                <button type="button" className="pill-btn" onClick={onClose}>
                  取消
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  disabled={submitting}
                  onClick={() => {
                    setSubmitting(true);
                    void onPickAndImportLocalVideos(syncPolicy)
                      .then((enqueued) => {
                        if (enqueued) onClose();
                      })
                      .finally(() => setSubmitting(false));
                  }}
                >
                  <Film size={13} />
                  <span>选择本地视频/音频文件</span>
                </button>
              </div>
            </div>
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
