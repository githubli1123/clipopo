import {
  ArrowCounterClockwiseIcon,
  CopyIcon,
  FolderOpenIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { ClipTraceRecord } from '@clipopo/shared';
import { useMemo, type JSX } from 'react';
import type { DesktopDocDto, DesktopSettingsDto } from '../../../shared/ipc.js';
import { useTargetDiagnosticTrace } from '../hooks/useDiagnostics.js';
import { extractHeadingsFromMarkdown } from '../markdown-codec/index.js';
import { formatDocFullTime } from '../utils/doc-time.js';
import { isSafeHttpUrl } from '../utils/markdown.js';
import { canReparseDoc } from '../utils/reparse.js';
import { sourceHost } from './document-kind.js';
import { syncBadgeText } from './sync-status.js';
import { Accordion, AccordionSection, IconButton } from './ui/index.js';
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

function focusFromKeyboardTrigger(panel: HTMLElement | null): void {
  if (
    panel &&
    document.activeElement?.matches('[aria-controls="document-inspector"]:focus-visible')
  ) {
    panel.querySelector('button')?.focus({ preventScroll: true });
  }
}

export function RightOutlinePanel(props: RightOutlinePanelProps): JSX.Element {
  const { doc, width = 280, overlay, onClose } = props;
  return (
    <aside
      ref={focusFromKeyboardTrigger}
      id="document-inspector"
      className="right-panel"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing)
          return;
        event.preventDefault();
        onClose();
      }}
      aria-label="大纲与文档信息"
      data-overlay={overlay || undefined}
      style={{ width }}
    >
      {doc ? (
        <DocumentInspector key={doc.id} {...props} doc={doc} />
      ) : (
        <div className={styles.noDocument}>
          未选择文档
          <IconButton size="small" icon={XIcon} label="关闭面板" onClick={onClose} />
        </div>
      )}
    </aside>
  );
}

function DocumentInspector({
  doc,
  settings,
  activeHeadingId,
  onCopyText,
  onOpenReparse,
  isReparsing,
  onClose,
}: RightOutlinePanelProps & { doc: DesktopDocDto }): JSX.Element {
  const headings = useMemo(() => extractHeadingsFromMarkdown(doc.contentMd), [doc.contentMd]);
  const firstLevel = headings.reduce((level, h) => Math.min(level, h.level), 6);
  const isClipDoc = doc.kind === 'article_clip' || doc.kind === 'video_note';
  const { trace, openFolder } = useTargetDiagnosticTrace({
    documentId: isClipDoc ? doc.id : null,
    enabled: isClipDoc,
    refreshKey: doc.updatedAt,
  });
  const { sourceUrl } = doc;
  const hasOutline = headings.length > 0;
  const closeButton = <IconButton size="small" icon={XIcon} label="关闭面板" onClick={onClose} />;

  return (
    <Accordion type="multiple" defaultValue={['outline', 'info']} className={styles.scroll}>
      {hasOutline && (
        <AccordionSection
          value="outline"
          title="章节目录"
          meta={headings.length}
          action={closeButton}
        >
          <nav className={styles.tocList} aria-label="章节目录">
            {headings.map((h) => (
              <button
                key={h.id}
                type="button"
                className={styles.tocItem}
                data-depth={Math.min(3, h.level - firstLevel)}
                aria-current={activeHeadingId === h.id ? 'location' : undefined}
                title={h.text}
                onClick={() => document.getElementById(h.id)?.scrollIntoView({ block: 'start' })}
              >
                {h.text}
              </button>
            ))}
          </nav>
        </AccordionSection>
      )}

      <AccordionSection
        value="info"
        title="文档信息"
        divider={hasOutline}
        action={
          <>
            {onOpenReparse && canReparseDoc(doc) && (
              <IconButton
                size="small"
                icon={ArrowCounterClockwiseIcon}
                label={isReparsing ? '解析中...' : '重新解析...'}
                disabled={isReparsing}
                onClick={onOpenReparse}
              />
            )}
            {!hasOutline && closeButton}
          </>
        }
      >
        {doc.syncStatus === 'conflict' && (
          <div className={styles.conflictAlert} role="alert">
            <WarningIcon size={14} aria-hidden="true" />
            <span>这是多端同步保留的冲突副本，请比对后决定保留或删除。</span>
          </div>
        )}
        <dl className={styles.properties}>
          {sourceUrl && (
            <>
              <dt>来源</dt>
              <dd className={styles.source}>
                {isSafeHttpUrl(sourceUrl) ? (
                  <a href={sourceUrl} target="_blank" rel="noopener noreferrer" title={sourceUrl}>
                    {sourceHost(sourceUrl) || sourceUrl}
                  </a>
                ) : (
                  <span>{sourceUrl}</span>
                )}
                {onCopyText && (
                  <IconButton
                    size="small"
                    icon={CopyIcon}
                    label="复制来源地址"
                    onClick={() => onCopyText(sourceUrl, '来源地址')}
                  />
                )}
              </dd>
            </>
          )}
          {doc.author && (
            <>
              <dt>作者</dt>
              <dd>{doc.author}</dd>
            </>
          )}
          <dt>字数</dt>
          <dd>{doc.wordCount.toLocaleString('zh-CN')}</dd>
          <dt>创建于</dt>
          <dd>{formatDocFullTime(doc.createdAt)}</dd>
          <dt>更新于</dt>
          <dd>{formatDocFullTime(doc.updatedAt)}</dd>
          <dt>同步状态</dt>
          <dd>{syncBadgeText(doc).label}</dd>
        </dl>
      </AccordionSection>

      <AccordionSection value="storage" title="存储与版本" divider>
        <dl className={styles.properties}>
          {doc.clipRule && (
            <>
              <dt>采集规则</dt>
              <dd>{doc.clipRule}</dd>
            </>
          )}
          <dt>云端版本</dt>
          <dd>v{doc.baseVersion}</dd>
          <dt>MD 镜像</dt>
          <dd>{settings?.mirrorEnabled ? '已开启' : '未开启'}</dd>
        </dl>
      </AccordionSection>
      {doc.assetHashes.length > 0 && (
        <AccordionSection value="assets" title="附件清单" meta={`${doc.assetHashes.length} 份`}>
          <ul className={styles.assets}>
            {doc.assetHashes.map((hash) => (
              <li key={hash}>
                <code title={`blob://${hash}`}>blob://{hash.slice(0, 12)}…</code>
                {onCopyText && (
                  <IconButton
                    size="small"
                    icon={CopyIcon}
                    label="复制附件地址"
                    onClick={() => onCopyText(`blob://${hash}`, '附件地址')}
                  />
                )}
              </li>
            ))}
          </ul>
        </AccordionSection>
      )}
      {trace && (
        <AccordionSection
          value="capture"
          title="采集记录"
          meta={<span data-outcome={trace.outcome}>{outcomes[trace.outcome]}</span>}
          action={
            <IconButton
              size="small"
              icon={FolderOpenIcon}
              label="打开诊断文件夹"
              onClick={() => void openFolder()}
            />
          }
        >
          <CaptureDetails trace={trace} />
        </AccordionSection>
      )}
    </Accordion>
  );
}

const outcomes = { ok: '正常', degraded: '部分完成', failed: '失败', canceled: '已取消' };

const reasons = new Map([
  ['L4_METADATA_FALLBACK', '仅获取到视频基本信息'],
  ['MISSING_AUDIO_TRACK', '视频无音轨'],
  ['TRANSCRIPT_UNAVAILABLE', '未获取到字幕或转写内容'],
  ['AI_SUMMARY_DEGRADED', 'AI 摘要不完整'],
  ['VIDEO_ARCHIVE_FAILED', '视频归档失败'],
  ['MEDIA_ARCHIVE_FAILED', '媒体归档失败'],
  ['EMPTY_OR_SHORT_CONTENT', '正文为空或过短'],
  ['SITE_SPEC_FALLBACK_USED', '已使用备用采集规则'],
]);

const stepNames = new Map([
  ['redirect', '页面跳转'],
  ['proxy_load', '加载页面'],
  ['challenge_cookie_retry', '重试页面验证'],
  ['challenge_wait_user', '等待手动验证'],
  ['gate_settle', '等待页面就绪'],
  ['state_extract', '提取页面数据'],
  ['lazy_scroll', '滚动加载'],
  ['post_scroll_settle', '等待内容加载'],
  ['dom_snapshot', '保存页面快照'],
  ['clean_engine', '清理正文'],
  ['media_archive', '归档媒体'],
  ['media_repair', '修复媒体'],
]);

function duration(ms: number): string {
  return ms < 1000 ? `${ms} 毫秒` : `${Number((ms / 1000).toFixed(2))} 秒`;
}

function CaptureDetails({ trace }: { trace: ClipTraceRecord }): JSX.Element {
  return (
    <>
      <dl className={styles.properties}>
        <dt>总耗时</dt>
        <dd title={`${trace.totalDurationMs} ms`}>{duration(trace.totalDurationMs)}</dd>
        {trace.degradedReasons.length > 0 && (
          <>
            <dt>原因</dt>
            <dd>
              {trace.degradedReasons.map((code) => (
                <div key={code} title={code}>
                  {reasons.get(code) ?? code}
                </div>
              ))}
            </dd>
          </>
        )}
        {trace.mediaFailures.length > 0 && (
          <>
            <dt>媒体失败</dt>
            <dd>{trace.mediaFailures.length} 项</dd>
          </>
        )}
      </dl>
      {trace.steps.length > 0 && (
        <Accordion type="single" collapsible>
          <AccordionSection value="steps" title="采集步骤" meta={`${trace.steps.length} 步`}>
            <ol className={styles.steps} aria-label="采集步骤">
              {trace.steps.map((s, idx) => (
                <li key={`${s.startedAt}-${idx}`} data-status={s.status}>
                  <span title={s.step}>{stepNames.get(s.step) ?? s.step}</span>
                  {s.durationMs > 0 && <span>{duration(s.durationMs)}</span>}
                  {s.detail && <div>{s.detail}</div>}
                </li>
              ))}
            </ol>
          </AccordionSection>
        </Accordion>
      )}
    </>
  );
}
