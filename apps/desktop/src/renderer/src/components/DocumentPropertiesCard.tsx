import type { VideoNoteStyle } from '@clipopo/shared';
import { ExternalLink, Plus, Sparkles, X } from 'lucide-react';
import { useState, type JSX } from 'react';
import type { DesktopDocDto, DesktopSettingsDto } from '../../../shared/ipc.js';
import { formatDocRelativeTime } from '../utils/doc-time.js';
import { domainLabelFromUrl, isSafeHttpUrl } from '../utils/markdown.js';
import { Button } from './ui/index.js';
import styles from './DocumentPropertiesCard.module.css';

interface DocumentPropertiesCardProps {
  readonly doc: DesktopDocDto;
  readonly settings?: DesktopSettingsDto | null;
  readonly onUpdateTags: (tags: string[]) => void;
  readonly onRegenerateNote?: (noteStyle: VideoNoteStyle) => void;
}

function formatMetaDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const rel = formatDocRelativeTime(iso, now);
  if (rel === '现在' || rel.includes('分钟') || rel.includes('小时') || rel === '昨天') {
    return `${rel}更新`;
  }
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日更新`;
}

export function DocumentPropertiesCard({
  doc,
  onUpdateTags,
  onRegenerateNote,
}: DocumentPropertiesCardProps): JSX.Element {
  const [addingTag, setAddingTag] = useState(false);
  const [newTagText, setNewTagText] = useState('');
  const [noteStyle, setNoteStyle] = useState<VideoNoteStyle>('concise');

  const readingMinutes = Math.max(1, Math.round(doc.wordCount / 300));
  const domain = domainLabelFromUrl(doc.sourceUrl, doc.kind);
  const hasSafeSource = Boolean(doc.sourceUrl && isSafeHttpUrl(doc.sourceUrl));

  function handleCommitTag(): void {
    const trimmed = newTagText.trim();
    if (trimmed && !doc.tags.includes(trimmed)) {
      onUpdateTags([...doc.tags, trimmed]);
    }
    setNewTagText('');
    setAddingTag(false);
  }

  return (
    <div className={styles.meta}>
      <div className={styles.row}>
        <span>{formatMetaDate(doc.updatedAt)}</span>
        <span className={styles.dot} aria-hidden="true">
          ·
        </span>
        <span>约 {readingMinutes} 分钟阅读</span>
        {doc.author && (
          <>
            <span className={styles.dot} aria-hidden="true">
              ·
            </span>
            <span>{doc.author}</span>
          </>
        )}
        {hasSafeSource && doc.sourceUrl && (
          <>
            <span className={styles.dot} aria-hidden="true">
              ·
            </span>
            <a
              href={doc.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.sourceLink}
              title={doc.sourceUrl}
            >
              <span>{domain.label}</span>
              <ExternalLink size={11} aria-hidden="true" />
            </a>
          </>
        )}

        <div className={styles.tags} aria-label="文档标签">
          {doc.tags.map((tag) => (
            <span key={tag} className={styles.tag}>
              <span>{tag}</span>
              <button
                type="button"
                className={styles.tagRemove}
                onClick={() => onUpdateTags(doc.tags.filter((t) => t !== tag))}
                aria-label={`移除标签 ${tag}`}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
          {addingTag ? (
            <input
              type="text"
              autoFocus
              aria-label="新标签名称"
              className={styles.tagInput}
              value={newTagText}
              onChange={(e) => setNewTagText(e.target.value)}
              onBlur={handleCommitTag}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleCommitTag();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setAddingTag(false);
                  setNewTagText('');
                }
              }}
              placeholder="输入标签回车"
            />
          ) : (
            <button type="button" className={styles.tagAdd} onClick={() => setAddingTag(true)}>
              <Plus size={11} aria-hidden="true" />
              <span>标签</span>
            </button>
          )}
        </div>
      </div>

      {doc.kind === 'video_note' && onRegenerateNote && (
        <div className={styles.videoRow}>
          <select
            aria-label="AI 笔记风格"
            className={styles.select}
            value={noteStyle}
            onChange={(e) => setNoteStyle(e.target.value as VideoNoteStyle)}
          >
            <option value="concise">精简总结</option>
            <option value="detailed">详尽笔记</option>
            <option value="timeline">时间轴拆解</option>
          </select>
          <Button icon={Sparkles} onClick={() => onRegenerateNote(noteStyle)}>
            重新生成并另存为副本
          </Button>
        </div>
      )}
    </div>
  );
}
