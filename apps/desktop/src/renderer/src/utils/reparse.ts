import type { ClipTraceRecord, MediaAsset } from '@clipopo/shared';
import type {
  ArticleReparseMode,
  ClipTaskDto,
  DesktopDocDto,
  DesktopDocSummaryDto,
  ReparseTargetMode,
  VideoJobDto,
  VideoReparseMode,
} from '../../../shared/ipc.js';
import { isSafeHttpUrl } from './markdown.js';

export type DocDegradedKind =
  'missing_media' | 'degraded_content' | 'placeholder_transcript' | 'degraded_video';

export interface DocDegradedStatus {
  readonly kind: DocDegradedKind;
  readonly message: string;
  readonly failedMediaCount?: number;
  readonly suggestedArticleMode?: ArticleReparseMode;
  readonly suggestedVideoMode?: VideoReparseMode;
}

export interface ActiveReparseStatus {
  readonly queue: 'clip' | 'video';
  readonly taskId: string;
  readonly status: 'queued' | 'running';
  readonly message: string;
  readonly label: string;
  readonly verification?: 'waiting' | 'closed';
}

export function waitingTaskLabel(task: ClipTaskDto): string {
  if (task.gateKind === 'long_video') return '等待时长确认';
  if (task.verificationPageClosed && task.error) return '需重新打开网页';
  return task.verificationPageClosed ? '等待继续采集' : '等待人工验证';
}

export function isRepairableArticleMediaItem(item: MediaAsset): boolean {
  if (item.kind === 'image') {
    return (item.status === 'failed' || !item.blobHash) && isSafeHttpUrl(item.sourceUrl);
  }
  if (item.kind === 'live_photo') {
    const missingPhoto =
      (item.status === 'failed' || !item.blobHash) && isSafeHttpUrl(item.sourceUrl);
    const missingMotion = Boolean(
      item.motionUrl && !item.motionBlobHash && isSafeHttpUrl(item.motionUrl),
    );
    return missingPhoto || missingMotion;
  }
  return false;
}

export function countRepairableArticleMedia(doc: DesktopDocDto): number {
  if (doc.kind !== 'article_clip' || !doc.mediaManifest) return 0;
  return doc.mediaManifest.filter(isRepairableArticleMediaItem).length;
}

export function canReparseDocSummary(
  doc: Pick<DesktopDocSummaryDto, 'kind' | 'sourceUrl'>,
): boolean {
  if (doc.kind === 'video_note') return true;
  if (doc.kind === 'article_clip') {
    return Boolean(doc.sourceUrl && isSafeHttpUrl(doc.sourceUrl));
  }
  return false;
}

export function canReparseDoc(doc: DesktopDocDto): boolean {
  if (canReparseDocSummary(doc)) return true;
  return countRepairableArticleMedia(doc) > 0;
}

function hasVoiceTimeline(content: string) {
  return /^## 语音转写与时间轴\s+\[[\d:]+\]\(#t=\d+\)/m.test(content);
}

export function isVideoNotePlaceholder(doc: Pick<DesktopDocDto, 'kind' | 'contentMd'>): boolean {
  if (doc.kind !== 'video_note' || hasVoiceTimeline(doc.contentMd)) return false;
  return (
    doc.contentMd.includes('> 转写来源：暂无字幕') ||
    doc.contentMd.includes('暂无可用字幕或转写内容')
  );
}

export function hasLocalArchivedVideo(doc: DesktopDocDto): boolean {
  const asset = doc.mediaManifest?.[0];
  return Boolean(asset?.blobHash);
}

export function hasRemoteVideoSource(doc: DesktopDocDto): boolean {
  if (doc.sourceUrl && isSafeHttpUrl(doc.sourceUrl)) return true;
  const assetUrl = doc.mediaManifest?.[0]?.sourceUrl;
  return Boolean(assetUrl && isSafeHttpUrl(assetUrl));
}

export function detectDocDegradedStatus(
  doc: DesktopDocDto,
  trace: ClipTraceRecord | null,
): DocDegradedStatus | null {
  if (doc.kind === 'article_clip') {
    const failedMediaCount = countRepairableArticleMedia(doc);
    const traceReasons = trace?.degradedReasons ?? [];
    const hasContentDegrade =
      traceReasons.includes('EMPTY_OR_SHORT_CONTENT') ||
      traceReasons.includes('SITE_SPEC_FALLBACK_USED') ||
      (doc.wordCount < 40 && (doc.mediaManifest?.length ?? 0) === 0 && Boolean(doc.sourceUrl));

    if (hasContentDegrade) {
      return {
        kind: 'degraded_content',
        message: '正文可能不完整。可查看来源页，或重新采集公开内容。',
        ...(failedMediaCount > 0 ? { failedMediaCount } : {}),
        suggestedArticleMode: 'full',
      };
    }
    if (failedMediaCount > 0) {
      return {
        kind: 'missing_media',
        message: doc.mediaManifest?.some(
          (item) =>
            item.kind === 'live_photo' &&
            item.motionUrl &&
            !item.motionBlobHash &&
            isSafeHttpUrl(item.motionUrl),
        )
          ? '部分实况图未保存完整。补抓缺失图片会一并尝试保存动态片段。'
          : `有 ${String(failedMediaCount)} 张图片未能离线归档，可补抓图片（保留现有正文修改）或重新采集网页。`,
        failedMediaCount,
        suggestedArticleMode: 'repair_media',
      };
    }
    const incomplete = doc.mediaManifest?.find(
      (item) =>
        (item.kind === 'live_photo' || item.kind === 'video' || item.kind === 'embed') &&
        item.archiveState === 'failed',
    );
    if (incomplete) {
      return {
        kind: 'degraded_content',
        message:
          incomplete.kind === 'live_photo'
            ? '实况图缺少动态片段。可重新采集网页。'
            : '部分视频或封面未能保存。可重新采集网页。',
        suggestedArticleMode: 'full',
      };
    }
    if (trace?.outcome === 'degraded') {
      return {
        kind: 'degraded_content',
        message: '上次采集处于降级状态，可尝试重新采集网页以获得更完整的内容。',
        suggestedArticleMode: 'full',
      };
    }
    return null;
  }

  if (doc.kind === 'video_note') {
    if (isVideoNotePlaceholder(doc)) {
      return {
        kind: 'placeholder_transcript',
        message: hasLocalArchivedVideo(doc)
          ? '未找到字幕。点击原片下方的「语音转写」可查看积分预估，也可以直接总结画面。'
          : '未找到字幕。请先离线保存或关联原片，再选择语音转写。',
        suggestedVideoMode: 'full_reparse',
      };
    }
    const archiveFailed = doc.mediaManifest?.[0]?.archiveState === 'failed';
    if ((trace?.outcome === 'degraded' && !hasVoiceTimeline(doc.contentMd)) || archiveFailed) {
      return {
        kind: 'degraded_video',
        message: '上次未能获取全部内容。可以用已有字幕整理笔记，也可以重新解析视频。',
        suggestedVideoMode: archiveFailed ? 'full_reparse' : 'subtitles_only',
      };
    }
  }
  return null;
}

export function isLikelyManuallyEdited(doc: DesktopDocDto): boolean {
  // A freshly synced document can have a local revision of 1 and years of remote edits.
  return doc.kind === 'video_note' || Math.max(doc.baseVersion ?? 1, doc.localRev ?? 1) > 1;
}

export function getDefaultReparseTargetMode(doc: DesktopDocDto): ReparseTargetMode {
  return isLikelyManuallyEdited(doc) ? 'copy' : 'overwrite';
}

export function findActiveReparseForDoc(
  docId: string | null | undefined,
  clipTasks: readonly ClipTaskDto[],
  videoJobs: readonly VideoJobDto[],
): ActiveReparseStatus | null {
  if (!docId) return null;
  const clipTask = clipTasks.find(
    (t) => t.docId === docId && (t.status === 'queued' || t.status === 'running'),
  );
  if (clipTask && (clipTask.status === 'queued' || clipTask.status === 'running')) {
    return {
      queue: 'clip',
      taskId: clipTask.id,
      status: clipTask.status,
      message: clipTask.message,
      verification:
        clipTask.stage === 'waiting_user' && clipTask.gateKind !== 'long_video'
          ? clipTask.verificationPageClosed
            ? 'closed'
            : 'waiting'
          : undefined,
      label:
        clipTask.stage === 'waiting_user'
          ? waitingTaskLabel(clipTask)
          : clipTask.status === 'queued'
            ? '排队中'
            : clipTask.reparseMode === 'repair_media'
              ? '正在补抓图片'
              : '正在重新采集',
    };
  }
  const videoJob = videoJobs.find(
    (j) =>
      j.docId === docId &&
      j.sourceKind === 'regenerate_note' &&
      (j.status === 'queued' || j.status === 'running'),
  );
  if (videoJob && (videoJob.status === 'queued' || videoJob.status === 'running')) {
    return {
      queue: 'video',
      taskId: videoJob.id,
      status: videoJob.status,
      message: videoJob.message,
      label:
        videoJob.reparseMode === 'full_reparse' ? '正在完整重新解析视频' : '正在用已有字幕整理笔记',
    };
  }
  return null;
}
