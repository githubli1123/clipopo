import {
  ArrowCounterClockwiseIcon,
  CopyIcon,
  FolderOpenIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { JSX } from 'react';
import { syncBadgeText } from './sync-status.js';
import type { DesktopDocDto, DesktopSettingsDto } from '../../../shared/ipc.js';
import { useTargetDiagnosticTrace } from '../hooks/useDiagnostics.js';
import { extractHeadingsFromMarkdown } from '../markdown-codec/index.js';
import { formatDocFullTime } from '../utils/doc-time.js';
import { sourceHost } from './document-kind.js';
import { isSafeHttpUrl } from '../utils/markdown.js';
import { canReparseDoc } from '../utils/reparse.js';
import { Button, IconButton } from './ui/index.js';
import styles from './RightOutlinePanel.module.css';

interface RightOutlinePanelProps {
  readonly doc: DesktopDocDto | null;
  readonly settings?: DesktopSettingsDto | null;
  readonly activeHeadingId?: string | null;
  readonly width?: number;
  readonly overlay?: boolean;
  readonly isReparsing?: boolean;
  readonly onCopyText?: (text: string, label: string) => void;
  readonly onOpenReparse?: () => void;
  readonly onClose: () => void;
}

export function RightOutlinePanel({
  doc,
  settings,
  activeHeadingId,
  width = 280,
  overlay = false,
  isReparsing = false,
  onCopyText,
  onOpenReparse,
  onClose,
}: RightOutlinePanelProps): JSX.Element {
  const headings = doc ? extractHeadingsFromMarkdown(doc.contentMd) : [];
  const isClipDoc = doc?.kind === 'article_clip' || doc?.kind === 'video_note';
  const { trace, openFolder } = useTargetDiagnosticTrace({
    documentId: isClipDoc ? doc.id : null,
    enabled: Boolean(isClipDoc),
    refreshKey: doc?.updatedAt ?? null,
  });
  const canReparse = Boolean(doc && onOpenReparse && canReparseDoc(doc));

  const syncLabel = doc ? syncBadgeText(doc).label : '';

  return (
    <aside className="right-panel" data-overlay={overlay || undefined} style={{ width }}>
      <header className={styles.header}>
        <span className={styles.headerTitle}>大纲与文档信息</span>
        <IconButton size="small" icon={XIcon} label="关闭面板" onClick={onClose} />
      </header>

      <div className={styles.scroll}>
        {!doc ? (
          <div className={styles.empty}>未选择文档</div>
        ) : (
          <>
            <section className={styles.section} aria-label="章节目录">
              <div className={styles.sectionTitle}>章节目录</div>
              {headings.length === 0 ? (
                <div className={styles.empty}>当前文档无章节标题</div>
              ) : (
                <div className={styles.tocList}>
                  {headings.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      className={styles.tocItem}
                      data-level={Math.min(h.level, 4)}
                      data-active={activeHeadingId === h.id || undefined}
                      aria-current={activeHeadingId === h.id ? 'location' : undefined}
                      onClick={() => {
                        document.getElementById(h.id)?.scrollIntoView({ block: 'start' });
                      }}
                    >
                      <span className={styles.tocText}>{h.text}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className={styles.section} aria-label="文档属性与存储">
              <div className={styles.sectionHead}>
                <span className={styles.sectionTitle}>文档属性与存储</span>
                {canReparse && !trace && onOpenReparse && (
                  <Button
                    variant="ghost"
                    icon={ArrowCounterClockwiseIcon}
                    disabled={isReparsing}
                    onClick={onOpenReparse}
                  >
                    {isReparsing ? '解析中...' : '重新解析...'}
                  </Button>
                )}
              </div>
              {doc.syncStatus === 'conflict' && (
                <div className={styles.conflictAlert} role="alert">
                  <WarningIcon size={14} aria-hidden="true" />
                  <span>这是多端同步保留的冲突副本，请比对后决定保留或删除。</span>
                </div>
              )}
              <div className={styles.properties}>
                {doc.sourceUrl && (
                  <div className={styles.metaRow}>
                    <span className={styles.metaLabel}>来源地址</span>
                    <div className={styles.sourceRow}>
                      {isSafeHttpUrl(doc.sourceUrl) ? (
                        <a
                          href={doc.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={styles.sourceUrl}
                          title={doc.sourceUrl}
                        >
                          {sourceHost(doc.sourceUrl) || doc.sourceUrl}
                        </a>
                      ) : (
                        <span className={styles.metaValue}>{doc.sourceUrl}</span>
                      )}
                      {onCopyText && (
                        <IconButton
                          size="small"
                          icon={CopyIcon}
                          label="复制来源地址"
                          onClick={() => onCopyText(doc.sourceUrl ?? '', '来源地址')}
                        />
                      )}
                    </div>
                  </div>
                )}
                {doc.author && (
                  <div className={styles.metaRow}>
                    <span className={styles.metaLabel}>作者</span>
                    <span className={styles.metaValue}>{doc.author}</span>
                  </div>
                )}
                <div className={styles.metaRow}>
                  <span className={styles.metaLabel}>字数</span>
                  <span className={styles.metaValue}>{doc.wordCount}</span>
                </div>
                <div className={styles.metaRow}>
                  <span className={styles.metaLabel}>创建于</span>
                  <span className={styles.metaValue}>{formatDocFullTime(doc.createdAt)}</span>
                </div>
                <div className={styles.metaRow}>
                  <span className={styles.metaLabel}>更新于</span>
                  <span className={styles.metaValue}>{formatDocFullTime(doc.updatedAt)}</span>
                </div>
                <div className={styles.metaRow}>
                  <span className={styles.metaLabel}>同步状态</span>
                  <span className={styles.metaValue}>{syncLabel}</span>
                </div>
                <details className={styles.details}>
                  <summary>存储与采集详情</summary>
                  <div className={styles.properties}>
                    {doc.clipRule && (
                      <div className={styles.metaRow}>
                        <span className={styles.metaLabel}>采集规则</span>
                        <span className={styles.metaValue}>{doc.clipRule}</span>
                      </div>
                    )}
                    <div className={styles.metaRow}>
                      <span className={styles.metaLabel}>云端版本</span>
                      <span className={styles.metaValue}>v{doc.baseVersion}</span>
                    </div>
                    <div className={styles.metaRow}>
                      <span className={styles.metaLabel}>MD 镜像</span>
                      <span className={styles.metaValue}>
                        {settings?.mirrorEnabled ? '已开启' : '未开启'}
                      </span>
                    </div>
                  </div>
                </details>
                {doc.assetHashes.length > 0 && (
                  <details className={styles.details}>
                    <summary>附件清单（{doc.assetHashes.length} 份）</summary>
                    <div className={styles.assetList}>
                      {doc.assetHashes.map((hash) => (
                        <span key={hash} className={styles.monoItem}>
                          blob://{hash.slice(0, 12)}...
                        </span>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            </section>

            {trace && (
              <section className={styles.section} aria-label="采集记录">
                <div className={styles.sectionHead}>
                  <span className={styles.sectionTitle}>采集记录</span>
                  <div className={styles.sectionActions}>
                    {canReparse && onOpenReparse && (
                      <Button
                        variant="ghost"
                        icon={ArrowCounterClockwiseIcon}
                        disabled={isReparsing}
                        onClick={onOpenReparse}
                      >
                        {isReparsing ? '解析中...' : '重新解析...'}
                      </Button>
                    )}
                    <Button variant="ghost" icon={FolderOpenIcon} onClick={() => void openFolder()}>
                      打开诊断文件夹
                    </Button>
                  </div>
                </div>
                <div className={styles.properties}>
                  <div className={styles.metaRow}>
                    <span className={styles.metaLabel}>结果</span>
                    <span className={styles.metaValue}>
                      <strong
                        className={styles.outcome}
                        data-state={
                          trace.outcome === 'ok'
                            ? 'ok'
                            : trace.outcome === 'degraded'
                              ? 'degraded'
                              : 'failed'
                        }
                      >
                        {trace.outcome === 'ok'
                          ? '正常'
                          : trace.outcome === 'degraded'
                            ? '降级完成'
                            : trace.outcome}
                      </strong>
                      （{trace.totalDurationMs} ms）
                    </span>
                  </div>
                  {trace.degradedReasons.length > 0 && (
                    <div className={styles.metaRow}>
                      <span className={styles.metaLabel}>降级原因</span>
                      <span className={styles.metaValue}>{trace.degradedReasons.join('、')}</span>
                    </div>
                  )}
                  {trace.mediaFailures.length > 0 && (
                    <div className={styles.metaRow}>
                      <span className={styles.metaLabel}>媒体失败</span>
                      <span className={styles.metaValue}>{trace.mediaFailures.length} 项</span>
                    </div>
                  )}
                  {trace.steps.length > 0 && (
                    <details className={styles.details}>
                      <summary>步骤时间轴（{trace.steps.length} 步）</summary>
                      <div className={styles.assetList}>
                        {trace.steps.map((s, idx) => (
                          <div key={`${s.startedAt}-${String(idx)}`} className={styles.monoItem}>
                            {s.step} ({s.durationMs}ms){s.detail ? ` — ${s.detail}` : ''}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
