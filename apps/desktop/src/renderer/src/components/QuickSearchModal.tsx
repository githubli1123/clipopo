import { FileText, Film, Globe, Search, X } from 'lucide-react';
import { useId, useMemo, useState, type JSX, type KeyboardEvent } from 'react';
import type { DesktopDocSummaryDto } from '../../../shared/ipc.js';
import { useQuickSearch } from '../hooks/useWorkspaceEffects.js';
import { formatDocRelativeTime } from '../utils/doc-time.js';
import { domainLabelFromUrl } from '../utils/markdown.js';
import { Button, Dialog, IconButton } from './ui/index.js';
import styles from './QuickSearchModal.module.css';

interface QuickSearchModalProps {
  readonly docs: readonly DesktopDocSummaryDto[];
  readonly onClose: () => void;
  readonly onSelectDoc: (id: string) => void;
}

function docKindIcon(kind: DesktopDocSummaryDto['kind']) {
  if (kind === 'article_clip') return Globe;
  if (kind === 'video_note') return Film;
  return FileText;
}

function docKindText(kind: DesktopDocSummaryDto['kind']): string {
  if (kind === 'article_clip') return '网页剪藏';
  if (kind === 'video_note') return '视频笔记';
  return '笔记';
}

export function QuickSearchModal({
  docs,
  onClose,
  onSelectDoc,
}: QuickSearchModalProps): JSX.Element {
  const [query, setQuery] = useState('');
  const listId = useId();
  const { results, loading, activeIndex, setActiveIndex, listRef } = useQuickSearch(docs, query);

  const safeActiveIndex = useMemo(() => {
    if (results.length === 0) return -1;
    return Math.min(Math.max(0, activeIndex), results.length - 1);
  }, [activeIndex, results.length]);

  function handleSelect(docId: string): void {
    onClose();
    onSelectDoc(docId);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      if (results.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % results.length);
    } else if (event.key === 'ArrowUp') {
      if (results.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + results.length) % results.length);
    } else if (event.key === 'Enter' && safeActiveIndex >= 0) {
      const target = results[safeActiveIndex];
      if (!target) return;
      event.preventDefault();
      handleSelect(target.id);
    }
  }

  return (
    <Dialog label="搜索文档" layout="settings" onClose={onClose}>
      <div className={styles.shell}>
        <div className={styles.inputRow}>
          <Search size={16} className={styles.searchIcon} aria-hidden="true" />
          <input
            type="text"
            data-initial-focus
            className={styles.input}
            aria-label="搜索文档"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listId}
            aria-activedescendant={safeActiveIndex < 0 ? undefined : listId + '-' + safeActiveIndex}
            value={query}
            placeholder="搜索标题、正文或标签..."
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          {query && (
            <IconButton size="small" icon={X} label="清除搜索" onClick={() => setQuery('')} />
          )}
        </div>

        <div
          className={styles.list}
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="搜索结果"
          aria-busy={loading}
        >
          {results.length === 0 ? (
            <div className={styles.empty}>
              <span>
                {loading
                  ? '正在搜索正文…'
                  : query.trim()
                    ? '没有找到相关内容'
                    : '保存网页、导入视频，或写下第一篇笔记'}
              </span>
              {!loading && query.trim() && (
                <Button variant="secondary" onClick={() => setQuery('')}>
                  清除搜索
                </Button>
              )}
            </div>
          ) : (
            results.map((doc, index) => {
              const Icon = docKindIcon(doc.kind);
              const domain = domainLabelFromUrl(doc.sourceUrl, doc.kind);
              const active = index === safeActiveIndex;
              return (
                <button
                  key={doc.id}
                  id={listId + '-' + index}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-active={active || undefined}
                  className={styles.row}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => handleSelect(doc.id)}
                >
                  <Icon
                    size={15}
                    strokeWidth={1.65}
                    className={styles.rowIcon}
                    aria-hidden="true"
                  />
                  <span className={styles.rowBody}>
                    <span className={styles.rowTitle}>{doc.title}</span>
                    <span className={styles.rowMeta}>
                      {docKindText(doc.kind)}
                      {domain.label && doc.kind !== 'note' ? ` · ${domain.label}` : ''}
                      {doc.tags.length > 0 ? ` · ${doc.tags.slice(0, 3).join(', ')}` : ''}
                    </span>
                  </span>
                  <span className={styles.rowTime}>{formatDocRelativeTime(doc.updatedAt)}</span>
                </button>
              );
            })
          )}
        </div>

        <footer className={styles.footer}>
          <div className={styles.hints}>
            <span>
              <kbd>↑↓</kbd>选择
            </span>
            <span>
              <kbd>Enter</kbd>打开
            </span>
            <span>
              <kbd>Esc</kbd>关闭
            </span>
          </div>
          <span role="status">{loading ? '搜索中...' : `${results.length} 项结果`}</span>
        </footer>
      </div>
    </Dialog>
  );
}
