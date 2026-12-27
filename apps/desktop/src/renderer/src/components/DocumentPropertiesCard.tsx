import type { VideoNoteStyle } from '@clipopo/shared';
import { Clock, Link2, Shield, Sparkles, Tag } from 'lucide-react';
import { useState, type JSX } from 'react';
import { syncBadgeText } from './sync-status.js';
import type { DesktopDocDto, DesktopSettingsDto } from '../../../shared/ipc.js';

interface DocumentPropertiesCardProps {
  readonly doc: DesktopDocDto;
  readonly settings: DesktopSettingsDto | null;
  readonly onUpdateTags: (tags: string[]) => void;
  readonly onRegenerateNote?: (noteStyle: VideoNoteStyle) => void;
}

export function DocumentPropertiesCard({
  doc,
  settings,
  onUpdateTags,
  onRegenerateNote,
}: DocumentPropertiesCardProps): JSX.Element {
  const [addingTag, setAddingTag] = useState(false);
  const [newTagText, setNewTagText] = useState('');
  const [noteStyle, setNoteStyle] = useState<VideoNoteStyle>('concise');

  function handleCommitTag(): void {
    const trimmed = newTagText.trim();
    if (trimmed && !doc.tags.includes(trimmed)) {
      onUpdateTags([...doc.tags, trimmed]);
    }
    setNewTagText('');
    setAddingTag(false);
  }

  return (
    <div className="props-card">
      <div className="prop-row">
        <span className="prop-label">
          <Tag size={13} />
          标签
        </span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, flex: 1 }}>
          {doc.tags.map((tag) => (
            <span key={tag} className="tag-chip">
              <span>{tag}</span>
              <button
                type="button"
                onClick={() => onUpdateTags(doc.tags.filter((t) => t !== tag))}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--muted)',
                  padding: 0,
                }}
                title="移除标签"
              >
                ×
              </button>
            </span>
          ))}
          {addingTag ? (
            <input
              type="text"
              autoFocus
              value={newTagText}
              onChange={(e) => setNewTagText(e.target.value)}
              onBlur={handleCommitTag}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleCommitTag();
                } else if (e.key === 'Escape') {
                  setAddingTag(false);
                  setNewTagText('');
                }
              }}
              placeholder="输入标签回车"
              style={{
                width: 110,
                padding: '2px 6px',
                borderRadius: 6,
                border: '1px solid var(--accent)',
                background: 'var(--surface)',
                fontSize: 12,
                outline: 'none',
              }}
            />
          ) : (
            <button
              type="button"
              onClick={() => setAddingTag(true)}
              style={{
                padding: '2px 8px',
                borderRadius: 6,
                border: '1px dashed var(--border)',
                background: 'transparent',
                color: 'var(--muted)',
                fontSize: 12,
              }}
            >
              + 标签
            </button>
          )}
        </div>
      </div>

      {doc.sourceUrl && (
        <div className="prop-row">
          <span className="prop-label">
            <Link2 size={13} />
            来源地址
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
            <span
              style={{
                color: 'var(--accent)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {doc.sourceUrl}
            </span>
            {doc.clipRule && (
              <span className="tag-chip" style={{ color: 'var(--muted)', flexShrink: 0 }}>
                {doc.clipRule}
              </span>
            )}
          </div>
        </div>
      )}

      <div className="prop-row">
        <span className="prop-label">
          <Shield size={13} />
          同步与存储
        </span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, color: 'var(--muted)' }}>
          <span style={{ color: 'var(--text)', fontWeight: 500 }}>{syncBadgeText(doc).label}</span>
          <span>·</span>
          <span>本地附件 {doc.assetHashes.length} 份</span>
          <span>·</span>
          <span>{settings?.mirrorEnabled ? 'MD 镜像已开启' : 'MD 镜像未开启'}</span>
        </div>
      </div>

      <div className="prop-row">
        <span className="prop-label">
          <Clock size={13} />
          更新时间
        </span>
        <span>{new Date(doc.updatedAt).toLocaleString()}</span>
      </div>

      {doc.kind === 'video_note' && onRegenerateNote && (
        <div className="prop-row">
          <span className="prop-label">
            <Sparkles size={13} />
            AI 笔记
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <select
              value={noteStyle}
              onChange={(e) => setNoteStyle(e.target.value as VideoNoteStyle)}
              style={{
                padding: '3px 8px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--bg)',
                fontSize: 12,
              }}
            >
              <option value="concise">精简总结</option>
              <option value="detailed">详尽笔记</option>
              <option value="timeline">时间轴拆解</option>
            </select>
            <button
              type="button"
              className="prose-media-live-btn"
              onClick={() => onRegenerateNote(noteStyle)}
            >
              <span>重新生成并另存为副本</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
