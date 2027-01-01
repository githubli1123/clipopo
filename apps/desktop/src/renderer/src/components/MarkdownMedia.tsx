import type { MediaAsset } from '@clipopo/shared';
import {
  ArrowSquareOutIcon,
  PlayIcon,
  SpeakerHighIcon,
  SquareIcon,
  VideoIcon,
} from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import {
  buildImageRequestSrc,
  isSafeHttpUrl,
  parseMediaRefId,
  resolveBlobImageSrc,
} from '../utils/markdown.js';
import { VideoAnalysisActions } from './VideoAnalysisActions.js';
import { MarkdownImage } from './MarkdownImage.js';

interface MarkdownMediaProps {
  readonly src?: string | Blob;
  readonly alt?: string;
  readonly mediaById: ReadonlyMap<string, MediaAsset>;
  readonly onArchiveMedia?: (mediaId: string) => void;
  readonly onReleaseMedia?: (mediaId: string) => void;
  readonly onAttachLocalMedia?: (mediaId: string) => void;
}

function providerLabel(provider?: string): string {
  if (!provider) return '嵌入视频';
  const lower = provider.toLowerCase();
  if (lower === 'bilibili') return 'Bilibili';
  if (lower === 'youtube') return 'YouTube';
  if (lower === 'vimeo') return 'Vimeo';
  return provider;
}

function archiveStateLabel(state?: MediaAsset['archiveState']): string | null {
  switch (state) {
    case 'needs_confirm':
      return '待确认归档';
    case 'downloading':
      return '下载归档中...';
    case 'failed':
      return '归档失败';
    case 'archived':
    case 'metadata_only':
    case undefined:
      return null;
  }
}

export function MarkdownMedia({
  src,
  alt,
  mediaById,
  onArchiveMedia,
  onReleaseMedia,
  onAttachLocalMedia,
}: MarkdownMediaProps): JSX.Element | null {
  const [playingMotionSrc, setPlayingMotionSrc] = useState<string | null>(null);
  const [failedMotionSrc, setFailedMotionSrc] = useState<string | null>(null);
  const [motionRetryState, setMotionRetryState] = useState<{
    readonly src: string;
    readonly count: number;
  }>({ src: '', count: 0 });
  const rawSrc = typeof src === 'string' ? src : undefined;
  const mediaId = parseMediaRefId(rawSrc);
  if (!mediaId) {
    return <MarkdownImage src={src} alt={alt} />;
  }

  const asset = mediaById.get(mediaId);
  if (!asset) {
    const label = alt?.trim() || mediaId;
    return <span className="prose-media-missing">媒体资源未找到：{label}</span>;
  }

  const label = alt?.trim() || asset.title || asset.alt || '媒体资源';
  const safeExternalUrl = isSafeHttpUrl(asset.sourceUrl) ? asset.sourceUrl : undefined;
  const localMediaSrc = asset.blobHash ? resolveBlobImageSrc(`blob://${asset.blobHash}`) : '';
  const posterSrc = asset.posterBlobHash
    ? resolveBlobImageSrc(`blob://${asset.posterBlobHash}`)
    : asset.posterUrl && isSafeHttpUrl(asset.posterUrl)
      ? asset.posterUrl
      : '';
  const motionSrc = asset.motionBlobHash
    ? resolveBlobImageSrc(`blob://${asset.motionBlobHash}`)
    : asset.motionUrl && isSafeHttpUrl(asset.motionUrl)
      ? asset.motionUrl
      : '';

  if (asset.kind === 'image' || asset.kind === 'live_photo') {
    const targetSrc = asset.blobHash
      ? `blob://${asset.blobHash}`
      : isSafeHttpUrl(asset.sourceUrl)
        ? asset.sourceUrl
        : undefined;
    if (asset.kind === 'live_photo') {
      const motionRetryCount = motionRetryState.src === motionSrc ? motionRetryState.count : 0;
      const motionRequestSrc = motionSrc ? buildImageRequestSrc(motionSrc, motionRetryCount) : '';
      const canPlayMotion = Boolean(motionRequestSrc);
      const isPlayingMotion = canPlayMotion && playingMotionSrc === motionSrc;
      const motionFailed = canPlayMotion && failedMotionSrc === motionRequestSrc;
      return (
        <span className="prose-media-card">
          {canPlayMotion && isPlayingMotion && !motionFailed ? (
            <video
              key={`${motionRequestSrc}#${String(motionRetryCount)}`}
              className="prose-media-video"
              autoPlay
              muted
              loop
              playsInline
              controls
              src={motionRequestSrc}
              poster={posterSrc || undefined}
              onError={() => {
                setFailedMotionSrc(motionRequestSrc);
                setPlayingMotionSrc(null);
              }}
            />
          ) : (
            <MarkdownImage src={targetSrc} alt={label} />
          )}
          <span className="prose-media-meta">
            <span className="prose-media-badge">Live Photo</span>
            <span className="prose-media-title">{label}</span>
            {motionFailed && <span className="prose-media-error">实况视频无法播放</span>}
            {canPlayMotion && (
              <button
                type="button"
                className="prose-media-live-btn"
                onClick={() => {
                  if (isPlayingMotion) {
                    setPlayingMotionSrc(null);
                    return;
                  }
                  if (motionFailed) {
                    setMotionRetryState({ src: motionSrc, count: motionRetryCount + 1 });
                    setFailedMotionSrc(null);
                    setPlayingMotionSrc(motionSrc);
                    return;
                  }
                  setFailedMotionSrc(null);
                  setPlayingMotionSrc(motionSrc);
                }}
              >
                {isPlayingMotion ? <SquareIcon size={11} /> : <PlayIcon size={11} />}
                <span>{isPlayingMotion ? '停止实况' : motionFailed ? '重试实况' : '播放实况'}</span>
              </button>
            )}
          </span>
        </span>
      );
    }
    return <MarkdownImage src={targetSrc} alt={label} />;
  }

  const timelineId = asset.role === 'decorative' ? undefined : asset.id;
  if (
    (asset.kind === 'video' || (asset.kind === 'embed' && asset.mimeType?.startsWith('video/'))) &&
    localMediaSrc
  ) {
    if (asset.role === 'decorative') {
      return (
        <span className="prose-media-card">
          <video
            className="prose-media-video"
            autoPlay
            muted
            loop
            playsInline
            preload="metadata"
            src={localMediaSrc}
            poster={posterSrc || undefined}
          />
        </span>
      );
    }
    return (
      <span className="prose-media-card" data-timeline-media={timelineId}>
        <video
          className="prose-media-video"
          controls
          preload="none"
          src={localMediaSrc}
          poster={posterSrc || undefined}
        />
        <span className="prose-media-meta">
          <VideoIcon size={14} />
          <span className="prose-media-title">{label}</span>
          {onReleaseMedia && safeExternalUrl && (
            <button
              type="button"
              className="prose-media-live-btn"
              onClick={() => onReleaseMedia(asset.id)}
            >
              <span>管理原片</span>
            </button>
          )}
        </span>
        <VideoAnalysisActions media={asset} />
      </span>
    );
  }

  if (asset.kind === 'audio' && localMediaSrc) {
    return (
      <span className="prose-media-card" data-timeline-media={timelineId}>
        <audio className="prose-media-audio" controls preload="metadata" src={localMediaSrc} />
        <span className="prose-media-meta">
          <SpeakerHighIcon size={14} />
          <span>{label}</span>
        </span>
        <VideoAnalysisActions media={asset} />
      </span>
    );
  }

  const badgeText =
    asset.kind === 'embed'
      ? providerLabel(asset.provider)
      : asset.kind === 'audio'
        ? '音频'
        : '视频';

  const statePill = archiveStateLabel(asset.archiveState);
  const canArchive =
    Boolean(onArchiveMedia) &&
    Boolean(safeExternalUrl) &&
    (asset.kind === 'video' || asset.kind === 'embed') &&
    asset.archiveState !== 'downloading';

  return (
    <span className="prose-media-card" data-timeline-media={timelineId}>
      {posterSrc && (
        <img
          className="prose-media-poster"
          src={posterSrc}
          alt={label}
          loading="lazy"
          referrerPolicy={isSafeHttpUrl(posterSrc) ? 'no-referrer' : undefined}
        />
      )}
      <span className="prose-media-meta">
        <span className="prose-media-badge">{badgeText}</span>
        {statePill && (
          <span className="prose-media-badge" data-state={asset.archiveState}>
            {statePill}
          </span>
        )}
        <span className="prose-media-title">{label}</span>
        {canArchive && onArchiveMedia && (
          <button
            type="button"
            className="prose-media-live-btn"
            onClick={() => onArchiveMedia(asset.id)}
          >
            <span>{asset.archiveState === 'failed' ? '重试离线保存' : '离线保存原片'}</span>
          </button>
        )}
        {onAttachLocalMedia && (asset.kind === 'video' || asset.kind === 'embed') && (
          <button
            type="button"
            className="prose-media-live-btn"
            onClick={() => onAttachLocalMedia(asset.id)}
          >
            <span>关联本地视频</span>
          </button>
        )}
        {safeExternalUrl && (
          <a
            href={safeExternalUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="prose-media-link"
          >
            <span>打开原链接</span>
            <ArrowSquareOutIcon size={14} />
          </a>
        )}
      </span>
      <VideoAnalysisActions media={asset} />
    </span>
  );
}
