import { recycleBinExpiresAt, RECYCLE_BIN_RETENTION_DAYS } from '@clipopo/shared';
import { XIcon } from '@phosphor-icons/react';
import { type JSX } from 'react';
import { useRecycleBin } from '../hooks/useRecycleBin.js';
import { Button, Dialog, IconButton } from './ui/index.js';
import styles from './RecycleBin.module.css';

function daysLeft(deletedAt: string | null): number {
  const expiry = recycleBinExpiresAt(deletedAt);
  return expiry ? Math.ceil((Date.parse(expiry) - Date.now()) / 86_400_000) : 0;
}

export function RecycleBin({
  readOnly,
  onRestored,
  onClose,
}: {
  readOnly: boolean;
  onRestored: () => Promise<void>;
  onClose: () => void;
}): JSX.Element {
  const { docs, error, retry, restoring, restore } = useRecycleBin(onRestored);
  const entries = docs
    ?.map((doc) => ({ doc, days: daysLeft(doc.deletedAt) }))
    .filter((entry) => entry.days > 0);
  return (
    <Dialog label="回收站" onClose={onClose}>
      <header className={styles.header}>
        <h2>回收站</h2>
        <IconButton data-initial-focus icon={XIcon} label="关闭回收站" onClick={onClose} />
      </header>
      <p className={styles.hint}>
        文档保留 {RECYCLE_BIN_RETENTION_DAYS} 天，恢复后回到原文件夹。
        {readOnly ? '当前只读，联网后可恢复。' : ''}
      </p>
      {error && (
        <div className={styles.error} role="alert">
          {error}
          {!entries && <Button onClick={retry}>重试</Button>}
        </div>
      )}
      {!entries && !error && <p role="status">正在读取回收站…</p>}
      {entries?.length === 0 && (
        <p className={styles.empty} role="status">
          回收站为空
        </p>
      )}
      <ul className={styles.items}>
        {entries?.map(({ doc, days }) => (
          <li key={doc.id}>
            <div>
              <div>{doc.title}</div>
              <span>
                剩余 {days} 天 · {doc.folderPath ?? '根目录'}
              </span>
            </div>
            <Button
              aria-label={'恢复「' + doc.title + '」'}
              busy={restoring === doc.id}
              disabled={readOnly || restoring !== null}
              onClick={() => void restore(doc.id)}
            >
              恢复
            </Button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
