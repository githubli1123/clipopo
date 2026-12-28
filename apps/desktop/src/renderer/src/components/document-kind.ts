import { ArticleIcon, FileTextIcon, VideoIcon } from '@phosphor-icons/react';

export const documentKinds = {
  article_clip: { icon: ArticleIcon, label: '网页剪藏' },
  note: { icon: FileTextIcon, label: '笔记' },
  video_note: { icon: VideoIcon, label: '视频笔记' },
};

export function sourceHost(source: string | null): string {
  if (!source) return '';
  try {
    const { hostname, protocol } = new URL(source);
    return protocol === 'http:' || protocol === 'https:' ? hostname.replace(/^www\./i, '') : '';
  } catch {
    return '';
  }
}
