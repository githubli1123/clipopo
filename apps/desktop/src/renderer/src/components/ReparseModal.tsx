import type { ClipTraceRecord } from '@clipopo/shared';
import { ArrowCounterClockwiseIcon, GlobeIcon, WarningIcon, XIcon } from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import { isServerVideoNote } from '../../../shared/clip-urls.js';
import type {
  ArticleReparseMode,
  ClipReparseInput,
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
  readonly onClose: () => void;
  readonly onOpenBrowser?: (url: string) => void;
  readonly onSubmitClip: (input: ClipReparseInput) => Promise<boolean>;
  readonly onSubmitVideo: (input: {
    readonly docId: string;
    readonly reparseMode: VideoReparseMode;
    readonly targetMode: ReparseTargetMode;
  }) => Promise<boolean>;
}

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
    onClose,
    onOpenBrowser,
    onSubmitClip,
    onSubmitVideo,
  } = props;

  const degraded = detectDocDegradedStatus(doc, trace);
  const failedMediaCount = countRepairableArticleMedia(doc);
  const hasSafeSource = Boolean(doc.sourceUrl && isSafeHttpUrl(doc.sourceUrl));
  const hasVideoSource = hasRemoteVideoSource(doc) || hasLocalArchivedVideo(doc);
  const likelyEdited = isLikelyManuallyEdited(doc);

  const defaultArticleMode: ArticleReparseMode =
    initialArticleMode ??
    (hasSafeSource
      ? degraded?.suggestedArticleMode === 'repair_media' && failedMediaCount > 0
        ? 'repair_media'
        : 'full'
      : 'repair_media');

  const defaultVideoMode: VideoReparseMode =
    initialVideoMode ?? degraded?.suggestedVideoMode ?? 'subtitles_only';

  const [articleMode, setArticleMode] = useState<ArticleReparseMode>(defaultArticleMode);
  const [videoMode, setVideoMode] = useState<VideoReparseMode>(defaultVideoMode);
  const [targetMode, setTargetMode] = useState<ReparseTargetMode>(() =>
    getDefaultReparseTargetMode(doc),
  );
  const [submitting, setSubmitting] = useState(false);

  const domain = domainLabelFromUrl(doc.sourceUrl, doc.kind);
  const isArticle = doc.kind === 'article_clip';
  const captureMode = isArticle
    ? articleMode
    : videoMode === 'full_reparse' && isServerVideoNote(doc)
      ? 'full'
      : null;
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
      const ok = captureMode
        ? await onSubmitClip({
            docId: doc.id,
            mode: captureMode,
            targetMode: captureMode === 'repair_media' ? 'overwrite' : targetMode,
          })
        : await onSubmitVideo({
            docId: doc.id,
            reparseMode: videoMode,
            targetMode,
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
          <IconButton
            data-initial-focus
            size="small"
            icon={XIcon}
            label="关闭窗口"
            onClick={onClose}
          />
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
                ? '用这台电脑的内置浏览器补抓缺失的图片和实况图的动态片段，保留已有标题和正文文字。'
                : '这台电脑会用内置浏览器的登录状态重新访问网页，再把网页快照交给云端提取正文。'}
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
                  ['subtitles_only', '用已有字幕整理笔记'],
                  ['full_reparse', '完整重新解析视频'],
                ]}
              />
              <p className={styles.fieldDesc}>
                {videoMode === 'full_reparse'
                  ? '重新检查视频来源，提取可用的字幕和关键帧。缺少字幕时，可在原片下方点击「语音转写」并确认积分。'
                  : '用本机已保存的字幕生成时间轴，不重新下载视频。'}
              </p>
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
                  ? doc.clipRule === 'restricted_stub'
                    ? '如果原任务仍在等待验证，会打开该任务。看到正文后，点击「继续采集」。'
                    : '覆盖后保留原目录和标签，并保存上一版正文，方便回退。'
                  : '保留当前文档，将新剪藏另存到原目录。'
                : targetMode === 'overwrite'
                  ? `原地更新当前文档，保留创建时间与已打标签（${String(doc.tags.length)} 个）。`
                  : captureMode
                    ? '保留当前文档，将新笔记另存到原目录，不复制标签。'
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
