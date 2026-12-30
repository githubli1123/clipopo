import { type JSX } from 'react';
import type { useVersionedDraft } from '../../hooks/useVersionedDraft.js';
import { Button, Dialog } from '../ui/index.js';
import styles from './EditorPanel.module.css';

export function DraftConflictDialog({
  draft,
  readOnly,
  flush,
}: {
  draft: ReturnType<typeof useVersionedDraft>;
  readOnly: boolean;
  flush: () => Promise<boolean>;
}): JSX.Element | null {
  const { conflict, resolving, resolve, error, dismiss } = draft;
  if (!conflict) return null;
  return (
    <Dialog
      label="云端文档有更新"
      onClose={() => {
        if (!resolving) dismiss();
      }}
    >
      <div className={styles.conflict}>
        <h2>云端文档有更新</h2>
        <p>你的草稿还在编辑器中。另存为笔记可以保留双方内容。覆盖云端后，可以回退到下方这一版。</p>
        <details>
          <summary>
            查看云端第 {conflict.baseVersion} 版 · {conflict.title}
          </summary>
          <pre>{conflict.contentMd}</pre>
        </details>
        {readOnly && <p role="status">当前只读，恢复连接后再继续。</p>}
        {error && <p role="alert">{error}</p>}
        <div className={styles.actions}>
          <Button variant="ghost" onClick={dismiss} disabled={resolving}>
            继续编辑
          </Button>
          <Button disabled={readOnly || resolving} onClick={() => void resolve('overwrite', flush)}>
            覆盖云端
          </Button>
          <Button
            variant="primary"
            data-initial-focus
            disabled={readOnly || resolving}
            onClick={() => void resolve('copy', flush)}
          >
            另存为新笔记
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
