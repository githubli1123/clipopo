import { ImageOff } from 'lucide-react';
import { useState, type JSX } from 'react';
import {
  buildImageRequestSrc,
  isExternalImageSrc,
  resolveBlobImageSrc,
} from '../utils/markdown.js';

interface MarkdownImageProps {
  readonly src?: string | Blob;
  readonly alt?: string;
}

export function MarkdownImage({ src, alt }: MarkdownImageProps): JSX.Element | null {
  const safeSrc = resolveBlobImageSrc(typeof src === 'string' ? src : undefined);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ readonly src: string; readonly count: number }>({
    src: '',
    count: 0,
  });

  if (!safeSrc) {
    return null;
  }

  const retryCount = retryState.src === safeSrc ? retryState.count : 0;
  const requestSrc = buildImageRequestSrc(safeSrc, retryCount);

  if (failedSrc === requestSrc) {
    const label = alt?.trim() ? `图片加载失败：${alt.trim()}` : '图片加载失败';
    return (
      <span className="prose-img-fallback" role="img" aria-label={alt || '图片加载失败'}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <ImageOff size={16} style={{ flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {label}
          </span>
        </span>
        <button
          type="button"
          className="prose-img-retry"
          onClick={() => {
            setRetryState({ src: safeSrc, count: retryCount + 1 });
            setFailedSrc(null);
          }}
        >
          重试
        </button>
      </span>
    );
  }

  return (
    <img
      key={`${requestSrc}#${String(retryCount)}`}
      src={requestSrc}
      alt={alt ?? ''}
      loading="lazy"
      referrerPolicy={isExternalImageSrc(safeSrc) ? 'no-referrer' : undefined}
      onError={() => setFailedSrc(requestSrc)}
    />
  );
}
