import { WarningCircleIcon, XIcon } from '@phosphor-icons/react';
import { useState } from 'react';
import type { ClipEnqueueResult } from '../../../shared/ipc.js';
import { toErrorMessage } from '../hooks/clipopoAppActions.js';
import { Button, Dialog, IconButton } from './ui/index.js';
import styles from './CaptureModal.module.css';

type Bookmark = ClipEnqueueResult['duplicates'][number];
type Choice = 'open' | 'overwrite' | 'copy';
export type ResolveDuplicate = (item: Bookmark, choice: Choice) => Promise<void>;

export function DuplicateBookmarkDialog({
  item,
  remaining,
  readOnly,
  onResolve,
  onNext,
  onClose,
}: {
  item: Bookmark;
  remaining: number;
  readOnly: boolean;
  onResolve: ResolveDuplicate;
  onNext: () => void;
  onClose: () => void;
}) {
  const [pending, setPending] = useState<Choice | null>(null);
  const [error, setError] = useState('');
  const busy = pending !== null;

  async function choose(choice: Choice) {
    if (busy) return;
    setPending(choice);
    setError('');
    try {
      await onResolve(item, choice);
      onNext();
    } catch (reason) {
      setError(toErrorMessage(reason));
      setPending(null);
    }
  }

  return (
    <Dialog
      label="该链接已收藏"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className={styles.content}>
        <header className={styles.header}>
          <h2>该链接已收藏</h2>
          {remaining > 1 && <span className={styles.hint}>还有 {remaining} 条待处理</span>}
          <IconButton
            icon={XIcon}
            label={remaining > 1 ? '取消处理剩余链接' : '关闭提示'}
            onClick={onClose}
            disabled={busy}
          />
        </header>
        <p className={styles.url}>{item.url}</p>
        <p>重新抓取并覆盖会替换正文，保留原目录和标签。你可以回退到覆盖前的上一版正文。</p>
        {readOnly && <p role="status">当前只读，联网后可重新抓取或另存。</p>}
        {error && (
          <div className={styles.error} role="alert">
            <WarningCircleIcon size={16} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        <div className={styles.actions}>
          <Button variant="ghost" disabled={busy} onClick={onNext}>
            {remaining > 1 ? '跳过这条' : '取消'}
          </Button>
          <Button
            disabled={busy || readOnly}
            busy={pending === 'overwrite'}
            onClick={() => void choose('overwrite')}
          >
            重新抓取并覆盖
          </Button>
          <Button
            disabled={busy || readOnly}
            busy={pending === 'copy'}
            onClick={() => void choose('copy')}
          >
            另存为新篇
          </Button>
          <Button
            variant="primary"
            data-initial-focus
            disabled={busy}
            busy={pending === 'open'}
            onClick={() => void choose('open')}
          >
            打开已有文档
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
