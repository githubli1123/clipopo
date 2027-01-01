import { DownloadSimpleIcon, FileTextIcon, FolderOpenIcon } from '@phosphor-icons/react';
import type { JSX } from 'react';
import { useMarkdownTransfer } from '../hooks/useMarkdownTransfer.js';
import styles from './settings/SettingsShared.module.css';
import { Button } from './ui/index.js';

interface MarkdownTransferSectionProps {
  readonly readOnly?: boolean;
  readonly onDocumentsChanged?: () => void;
}

export function MarkdownTransferSection(props: MarkdownTransferSectionProps): JSX.Element {
  const transfer = useMarkdownTransfer(props.onDocumentsChanged);
  const busy = transfer.busyAction !== null;
  return (
    <>
      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>Markdown 导入与导出</h3>
        <div className={styles.card}>
          <div className={styles.row}>
            <div className={styles.rowText}>
              <div className={styles.rowTitle}>导出为标准 Markdown</div>
              <div className={styles.rowHint}>
                按最多 3 层目录结构导出标准 Markdown 与相对路径图片附件，便于备份、Obsidian
                阅读或再导入。
              </div>
            </div>
            <Button
              icon={DownloadSimpleIcon}
              busy={transfer.busyAction === 'export'}
              disabled={busy}
              onClick={() => void transfer.exportWorkspace()}
            >
              导出 Markdown...
            </Button>
          </div>

          <div className={styles.row}>
            <div className={styles.rowText}>
              <div className={styles.rowTitle}>从 Markdown 导入</div>
              <div className={styles.rowHint}>
                兼容本应用导出目录、Obsidian 与 Notion 导出的 Markdown 及相对图片；超过 3
                层的子文件夹会归入第 3 层目录。音视频仅保留原链接。
                {props.readOnly ? '联网后可导入。' : '导入会将文档及图片上传到当前账号。'}
              </div>
            </div>
            <div className={styles.inlineRow}>
              <Button
                icon={FolderOpenIcon}
                busy={transfer.busyAction === 'import_dir'}
                disabled={busy || props.readOnly}
                onClick={() => void transfer.importFromDirectory()}
              >
                导入文件夹...
              </Button>
              <Button
                icon={FileTextIcon}
                busy={transfer.busyAction === 'import_files'}
                disabled={busy || props.readOnly}
                onClick={() => void transfer.importFromFiles()}
              >
                导入文件...
              </Button>
            </div>
          </div>
        </div>
      </section>

      {transfer.feedback && (
        <div
          className={styles.notice}
          data-tone={transfer.feedback.tone === 'neutral' ? undefined : transfer.feedback.tone}
          role={transfer.feedback.tone === 'danger' ? 'alert' : 'status'}
        >
          {transfer.feedback.message}
          {transfer.feedback.issues?.length ? (
            <details>
              <summary>查看导入问题</summary>
              {transfer.feedback.issues.map(({ path, message }, index) => (
                <div key={index}>
                  {path} · {message}
                </div>
              ))}
            </details>
          ) : null}
        </div>
      )}
    </>
  );
}
