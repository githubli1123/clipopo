import { WarningIcon } from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import type { DesktopSession } from '../hooks/useDesktopSession.js';
import { Button, Dialog, TextArea } from './ui/index.js';
import styles from './ReadOnlyNotice.module.css';
import shared from './settings/SettingsShared.module.css';

export function InterruptedDraftNotice({
  session,
  onSaveCopy,
}: {
  onSaveCopy?: (draft: NonNullable<DesktopSession['pending']>) => Promise<boolean>;
  session: DesktopSession;
}): JSX.Element | null {
  const { pending, dismiss } = session;
  const [open, setOpen] = useState(false);
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState('');
  if (!pending)
    return session.storageError ? (
      <div role="alert" className={styles.notice}>
        无法访问本机草稿，请保存或复制正文后再退出。
      </div>
    ) : null;
  const text = pending.title
    ? '# ' + pending.title + '\n\n' + pending.contentMd
    : pending.contentMd;

  async function recover() {
    if (!pending || !onSaveCopy) return;
    setCopying(true);
    try {
      if (!(await onSaveCopy(pending))) {
        setError('另存失败，草稿已保留。也可以复制正文。');
        return;
      }
      dismiss();
      setOpen(false);
    } finally {
      setCopying(false);
    }
  }

  async function copy() {
    setCopying(true);
    try {
      await navigator.clipboard.writeText(text);
      dismiss();
      setOpen(false);
    } catch {
      setError('复制失败，请选中文字后手动复制。');
    } finally {
      setCopying(false);
    }
  }

  return (
    <div role="status" className={styles.notice}>
      <WarningIcon size={16} aria-hidden="true" />
      <span>发现未保存的草稿，可取回继续编辑。</span>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        查看草稿
      </Button>
      {open && (
        <Dialog label="取回未保存的草稿" onClose={() => !copying && setOpen(false)}>
          <div className={shared.groupSection}>
            <TextArea
              label="未保存的草稿"
              readOnly
              data-initial-focus
              value={text}
              rows={8}
              error={error}
            />
            <div className={shared.rowHint}>另存会创建新笔记，保留原文档。复制后请粘贴保存。</div>
            <div className={shared.actions}>
              <Button disabled={copying} onClick={() => setOpen(false)}>
                稍后查看
              </Button>
              {onSaveCopy && (
                <Button disabled={copying} onClick={() => void recover()}>
                  另存为新笔记
                </Button>
              )}
              <Button variant="primary" busy={copying} onClick={() => void copy()}>
                复制并关闭
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
