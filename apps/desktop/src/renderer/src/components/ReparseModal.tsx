import type { ClipTraceRecord, VideoNoteStyle } from '@clipopo/shared';
import { ArrowCounterClockwiseIcon, GlobeIcon, WarningIcon, XIcon } from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import type {
  ArticleReparseMode,
  DesktopDocDto,
  ReparseTargetMode,
  VideoReparseMode,
} from '../../../shared/ipc.js';
import { domainLabelFromUrl, isSafeHttpUrl } from '../utils/markdown.js';
import {
  countRepairableArticleMedia,
  detectDocDegradedStatus,
  getDefaultReparseTargetMode,
  hasLocalArchivedVideo,
  hasRemoteVideoSource,
  isLikelyManuallyEdited,
} from '../utils/reparse.js';
import { Button, Dialog, IconButton, SegmentedControl } from './ui/index.js';
import styles from './ReparseModal.module.css';

export interface ReparseModalProps {
  readonly doc: DesktopDocDto;
  readonly trace?: ClipTraceRecord | null;
  readonly initialArticleMode?: ArticleReparseMode;
  readonly initialVideoMode?: VideoReparseMode;
  readonly defaultNoteStyle?: VideoNoteStyle;
  readonly onClose: () => void;
  readonly onOpenBrowser?: (url: string) => void;
  readonly onSubmitArticle: (input: {
    readonly docId: string;
    readonly mode: ArticleReparseMode;
    readonly targetMode: ReparseTargetMode;
  }) => Promise<boolean>;
  readonly onSubmitVideo: (input: {
    readonly docId: string;
    readonly reparseMode: VideoReparseMode;
    readonly targetMode: ReparseTargetMode;
    readonly noteStyle: VideoNoteStyle;
  }) => Promise<boolean>;
}

const NOTE_STYLE_OPTIONS: readonly (readonly [VideoNoteStyle, string])[] = [
  ['concise', '精简总结'],
  ['detailed', '详尽笔记'],
  ['timeline', '时间轴拆解'],
];

const TARGET_MODE_OPTIONS: readonly (readonly [ReparseTargetMode, string])[] = [
  ['overwrite', '覆盖当前文档'],
  ['copy', '另存为新副本'],
];

export function ReparseModal(props: ReparseModalProps): JSX.Element {
  const {
    doc,
    trace = null,
    initialArticleMode,
    initialVideoMode,
    defaultNoteStyle = 'concise',
    onClose,
    onOpenBrowser,
    onSubmitArticle,
    onSubmitVideo,
  } = props;

  const degraded = detectDocDegradedStatus(doc, trace);
  const failedMediaCount = countRepairableArticleMedia(doc);
  const hasSafeSource = Boolean(doc.sourceUrl && isSafeHttpUrl(doc.sourceUrl));
  const hasVideoSource = hasRemoteVideoSource(doc) || hasLocalArchivedVideo(doc);
  const likelyEdited = isLikelyManuallyEdited(doc, degraded);

  const defaultArticleMode: ArticleReparseMode =
    initialArticleMode ??
    (hasSafeSource
      ? degraded?.suggestedArticleMode === 'repair_media' && failedMediaCount > 0
        ? 'repair_media'
        : 'full'
      : 'repair_media');

  const defaultVideoMode: VideoReparseMode =
    initialVideoMode ?? degraded?.suggestedVideoMode ?? 'summary_only';

  const [articleMode, setArticleMode] = useState<ArticleReparseMode>(defaultArticleMode);
  const [videoMode, setVideoMode] = useState<VideoReparseMode>(defaultVideoMode);
  const [selectedNoteStyle, setSelectedNoteStyle] = useState<VideoNoteStyle | null>(null);
  const [targetMode, setTargetMode] = useState<ReparseTargetMode>(() =>
    getDefaultReparseTargetMode(doc, degraded),
  );
  const [submitting, setSubmitting] = useState(false);

  const noteStyle: VideoNoteStyle = selectedNoteStyle ?? defaultNoteStyle;

  const domain = domainLabelFromUrl(doc.sourceUrl, doc.kind);
  const isArticle = doc.kind === 'article_clip';
  const showTargetSelector = !isArticle || articleMode === 'full';
  const showOverwriteWarning = showTargetSelector && likelyEdited && targetMode === 'overwrite';

  const canSubmit = isArticle
    ? articleMode === 'full'
      ? hasSafeSource
      : failedMediaCount > 0
    : hasVideoSource;

  async function handleSubmit(): Promise<void> {
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    try {
      const ok = isArticle
        ? await onSubmitArticle({
            docId: doc.id,
            mode: articleMode,
            targetMode: articleMode === 'repair_media' ? 'overwrite' : targetMode,
          })
        : await onSubmitVideo({
            docId: doc.id,
            reparseMode: videoMode,
            targetMode,
            noteStyle,
          });
      if (ok) {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog label="重新解析文档" onClose={onClose}>
      <div className={styles.content}>
        <div className={styles.header}>
          <h2>{isArticle ? '重新解析网页剪藏' : '重新解析视频笔记'}</h2>
          <IconButton size="small" icon={XIcon} label="关闭窗口" onClick={onClose} />
        </div>

        <div className={styles.docSummary}>
          <span className={styles.docTitle} title={doc.title}>
            {doc.title}
          </span>
          <span className={styles.docMeta}>
            {isArticle ? '网页剪藏' : '视频笔记'}
            {domain.label ? ` · ${domain.label}` : ''}
            {doc.tags.length > 0 ? ` · ${String(doc.tags.length)} 个标签` : ''}
          </span>
        </div>

        {isArticle ? (
          <div className={styles.field}>
            <span className={styles.fieldLabel}>解析方式</span>
            {failedMediaCount > 0 && hasSafeSource ? (
              <SegmentedControl
                label="网页解析方式"
                stretch
                value={articleMode}
                onChange={setArticleMode}
                options={[
                  ['full', '重新采集网页'],
                  ['repair_media', `仅补抓缺失图片（${String(failedMediaCount)}）`],
                ]}
              />
            ) : null}
            <p className={styles.fieldDesc}>
              {articleMode === 'repair_media'
                ? '不改动当前标题与正文文字，仅使用当前浏览器会话重新拉取未归档成功的图片并替换为离线资源。'
                : '云端会重新访问公开网页，提取正文并归档图片。不会使用本机浏览器的登录信息。'}
            </p>
          </div>
        ) : (
          <>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>解析深度</span>
              <SegmentedControl
                label="视频解析深度"
                stretch
                value={videoMode}
                onChange={setVideoMode}
                options={[
                  ['summary_only', '仅重新生成 AI 笔记'],
                  ['full_reparse', '完整重新解析视频'],
                ]}
              />
              <p className={styles.fieldDesc}>
                {videoMode === 'full_reparse'
                  ? '忽略旧字幕缓存，重新嗅探视频源、提取字幕或语音转写并生成笔记，适合补登录或新配转写密钥后修复。'
                  : '优先复用已有字幕或转写缓存，快速切换总结风格或重新调用大模型，不重新下载视频。'}
              </p>
            </div>

            <div className={styles.field}>
              <span className={styles.fieldLabel}>AI 笔记风格</span>
              <SegmentedControl
                label="AI 笔记风格"
                stretch
                value={noteStyle}
                onChange={setSelectedNoteStyle}
                options={NOTE_STYLE_OPTIONS}
              />
            </div>

            {!hasVideoSource && (
              <div className={styles.notice} role="alert">
                <WarningIcon size={14} className={styles.noticeIcon} aria-hidden="true" />
                <span>
                  该视频笔记既没有来源链接，也未关联本地原片。请先在文档内点击「关联本地视频」后再重新解析。
                </span>
              </div>
            )}
          </>
        )}

        {showTargetSelector && (
          <div className={styles.field}>
            <span className={styles.fieldLabel}>保存方式</span>
            <SegmentedControl
              label="保存方式"
              stretch
              value={targetMode}
              onChange={setTargetMode}
              options={TARGET_MODE_OPTIONS}
            />
            <p className={styles.fieldDesc}>
              {isArticle
                ? targetMode === 'overwrite'
                  ? '覆盖后保留原目录和标签，并保存上一版正文，方便回退。'
                  : '保留当前文档，将新剪藏另存到原目录。'
                : targetMode === 'overwrite'
                  ? `原地更新当前文档，保留创建时间与已打标签（${String(doc.tags.length)} 个）。`
                  : '保留当前文档不动，将重新解析结果另存为一篇新文档并继承原标签。'}
            </p>
          </div>
        )}

        {showOverwriteWarning && (
          <div className={styles.notice} role="alert">
            <WarningIcon size={14} className={styles.noticeIcon} aria-hidden="true" />
            <span>该文档在采集后可能有过修改。覆盖会替换当前正文，标签将保留。</span>
          </div>
        )}

        <div className={styles.footer}>
          {hasSafeSource && doc.sourceUrl && onOpenBrowser && (
            <Button
              variant="ghost"
              icon={GlobeIcon}
              onClick={() => onOpenBrowser(doc.sourceUrl ?? '')}
            >
              内置浏览器打开来源页
            </Button>
          )}
          <div className={styles.footerRight}>
            <Button onClick={onClose}>取消</Button>
            <Button
              data-initial-focus
              variant="primary"
              icon={ArrowCounterClockwiseIcon}
              busy={submitting}
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
            >
              {isArticle && articleMode === 'repair_media' ? '开始补抓图片' : '开始重新解析'}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
