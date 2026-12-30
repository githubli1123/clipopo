import { DownloadSimpleIcon, FileTextIcon, FolderOpenIcon, TrashIcon } from '@phosphor-icons/react';
import type { JSX } from 'react';
import { useMarkdownTransfer } from '../hooks/useMarkdownTransfer.js';
import styles from './settings/SettingsShared.module.css';
import { Button, Dialog } from './ui/index.js';

interface MarkdownTransferSectionProps {
  readonly readOnly?: boolean;
  readonly onDocumentsChanged?: () => void;
}

export function MarkdownTransferSection(props: MarkdownTransferSectionProps): JSX.Element {
  const transfer = useMarkdownTransfer(props.onDocumentsChanged);
  const busy = transfer.busyAction !== null;
  const legacy = transfer.legacySummary;

  const legacyBreakdown: string[] = [];
  if (legacy && legacy.unownedCount > 0) {
    legacyBreakdown.push(`未归属账号 ${String(legacy.unownedCount)} 篇`);
  }
  if (legacy && legacy.localOnlyCount > 0) {
    legacyBreakdown.push(`仅本地 ${String(legacy.localOnlyCount)} 篇`);
  }
  if (legacy && legacy.conflictCount > 0) {
    legacyBreakdown.push(`冲突副本 ${String(legacy.conflictCount)} 篇`);
  }
  if (legacy && legacy.pendingRevokeCount > 0) {
    legacyBreakdown.push(`待撤云 ${String(legacy.pendingRevokeCount)} 篇`);
  }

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
                层的子文件夹会自动迁移归入第 3 层目录。
                {props.readOnly ? '联网并登录后可导入。' : '导入会将文档及图片上传到当前账号。'}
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

          {transfer.feedback && (
            <div className={styles.rowBlock}>
              <div
                className={styles.notice}
                data-tone={
                  transfer.feedback.tone === 'neutral' ? undefined : transfer.feedback.tone
                }
                role={transfer.feedback.tone === 'danger' ? 'alert' : 'status'}
              >
                {transfer.feedback.message}
              </div>
            </div>
          )}
        </div>
      </section>

      {legacy && legacy.totalCount > 0 && (
        <section className={styles.groupSection}>
          <h3 className={styles.groupTitle}>旧版本地数据迁移备份</h3>
          <div className={styles.card}>
            <div className={styles.row}>
              <div className={styles.rowText}>
                <div className={styles.rowTitle}>
                  检测到 {String(legacy.totalCount)} 篇旧版本地文档
                </div>
                <div className={styles.rowHint}>
                  包含：{legacyBreakdown.join('、')}。先完整导出为标准 Markdown
                  并校验落盘，确认后再清空旧本地记录（绝不自动上传仅本地内容）。
                </div>
              </div>
              <Button
                icon={TrashIcon}
                busy={transfer.busyAction === 'legacy_export'}
                disabled={busy}
                onClick={() => void transfer.startLegacyExportAndClear()}
              >
                导出备份并清理...
              </Button>
            </div>
          </div>
        </section>
      )}

      {transfer.pendingLegacyClear && (
        <Dialog
          label="确认清空旧本地记录"
          onClose={() => {
            if (transfer.busyAction !== 'legacy_clear') {
              transfer.cancelLegacyClear();
            }
          }}
        >
          <div className={styles.cardPadded}>
            <h3 className={styles.groupTitle}>旧本地数据已导出为 Markdown</h3>
            <p className={styles.rowHint}>
              已将 {String(transfer.pendingLegacyClear.exportedCount)} 篇旧本地文档与{' '}
              {String(transfer.pendingLegacyClear.assetCount)} 个附件完整导出并校验落盘至：
            </p>
            <div className={styles.monoHint}>{transfer.pendingLegacyClear.targetDir}</div>
            <p className={styles.rowHint}>
              确认清空应用内的这 {String(transfer.pendingLegacyClear.exportedCount)}{' '}
              篇旧本地记录吗？导出目录中的 Markdown 文件会永久保留，后续随时可以重新导入。
            </p>
            <div className={styles.actions}>
              <Button
                data-initial-focus
                disabled={transfer.busyAction === 'legacy_clear'}
                onClick={transfer.cancelLegacyClear}
              >
                暂不清空
              </Button>
              <Button
                variant="danger"
                busy={transfer.busyAction === 'legacy_clear'}
                onClick={() => void transfer.confirmLegacyClear()}
              >
                确认清空旧本地记录
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
