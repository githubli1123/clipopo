import type { MediaAsset } from '@clipopo/shared';
import { ExternalLink, Film, Play, Square, Volume2 } from 'lucide-react';
import { useState, type JSX } from 'react';
import { isSafeHttpUrl, parseMediaRefId, resolveBlobImageSrc } from '../utils/markdown.js';
import { MarkdownImage } from './MarkdownImage.js';

interface MarkdownMediaProps {
  readonly src?: string | Blob;
  readonly alt?: string;
  readonly mediaById: ReadonlyMap<string, MediaAsset>;
}

function providerLabel(provider?: string): string {
  if (!provider) return '嵌入视频';
  const lower = provider.toLowerCase();
  if (lower === 'bilibili') return 'Bilibili';
  if (lower === 'youtube') return 'YouTube';
  if (lower === 'vimeo') return 'Vimeo';
  return provider;
}

export function MarkdownMedia({ src, alt, mediaById }: MarkdownMediaProps): JSX.Element | null {
  const [playingMotion, setPlayingMotion] = useState(false);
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
      const canPlayMotion = Boolean(motionSrc);
      return (
        <span className="prose-media-card">
          {canPlayMotion && playingMotion ? (
            <video
              className="prose-media-video"
              autoPlay
              muted
              loop
              playsInline
              controls
              src={motionSrc}
              poster={posterSrc || undefined}
            />
          ) : (
            <MarkdownImage src={targetSrc} alt={label} />
          )}
          <span className="prose-media-meta">
            <span className="prose-media-badge">Live Photo</span>
            <span className="prose-media-title">{label}</span>
            {canPlayMotion && (
              <button
                type="button"
                className="prose-media-live-btn"
                onClick={() => setPlayingMotion((prev) => !prev)}
              >
                {playingMotion ? <Square size={11} /> : <Play size={11} />}
                <span>{playingMotion ? '停止实况' : '播放实况'}</span>
              </button>
            )}
          </span>
        </span>
      );
    }
    return <MarkdownImage src={targetSrc} alt={label} />;
  }

  if (asset.kind === 'video' && localMediaSrc) {
    return (
      <span className="prose-media-card">
        <video
          className="prose-media-video"
          controls
          preload="metadata"
          src={localMediaSrc}
          poster={posterSrc || undefined}
        />
        <span className="prose-media-meta">
          <Film size={14} />
          <span>{label}</span>
        </span>
      </span>
    );
  }

  if (asset.kind === 'audio' && localMediaSrc) {
    return (
      <span className="prose-media-card">
        <audio className="prose-media-audio" controls preload="metadata" src={localMediaSrc} />
        <span className="prose-media-meta">
          <Volume2 size={14} />
          <span>{label}</span>
        </span>
      </span>
    );
  }

  const badgeText =
    asset.kind === 'embed'
      ? providerLabel(asset.provider)
      : asset.kind === 'audio'
        ? '音频资源（离线缓存预留）'
        : '视频资源（离线缓存预留）';

  return (
    <span className="prose-media-card">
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
        <span className="prose-media-title">{label}</span>
        {safeExternalUrl && (
          <a
            href={safeExternalUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="prose-media-link"
          >
            <span>打开原链接</span>
            <ExternalLink size={12} />
          </a>
        )}
      </span>
    </span>
  );
}
