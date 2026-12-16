import type { CleanRequest, ClipDocMeta } from '@clipopo/shared';
import type { SiteAdapter } from '../types.js';

function textBySelector(doc: Document, selector: string): string | undefined {
  try {
    const text = doc.querySelector(selector)?.textContent?.trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

function extractCssBgUrls(rawStyle: string | null): string[] {
  if (!rawStyle) return [];
  const urls: string[] = [];
  const re = /url\(\s*['"]?(https?:\/\/[^'")\s]+)['"]?\s*\)/gi;
  let match: RegExpExecArray | null = re.exec(rawStyle);
  while (match) {
    if (match[1]) {
      urls.push(match[1]);
    }
    match = re.exec(rawStyle);
  }
  return urls;
}

function rescueSwiperBgImages(doc: Document, noteContainer: Element): void {
  for (const slide of Array.from(noteContainer.querySelectorAll('.swiper-slide'))) {
    if (slide.classList.contains('swiper-slide-duplicate')) {
      slide.remove();
      continue;
    }
    if (slide.querySelector('img')) continue;
    const candidates = [
      ...extractCssBgUrls(slide.getAttribute('style')),
      ...Array.from(slide.querySelectorAll('[style]')).flatMap((el) =>
        extractCssBgUrls(el.getAttribute('style')),
      ),
    ];
    for (const url of new Set(candidates)) {
      const img = doc.createElement('img');
      img.setAttribute('src', url);
      slide.appendChild(img);
    }
  }
}

function appendDescriptionIfMissing(
  doc: Document,
  noteContainer: Element,
  description?: string,
): void {
  const existingText =
    noteContainer.querySelector('#detail-desc, .note-text')?.textContent?.trim() ?? '';
  const trimmedDesc = description?.trim();
  if (existingText || !trimmedDesc) {
    return;
  }
  const descEl = doc.createElement('div');
  descEl.setAttribute('id', 'detail-desc');
  for (const line of trimmedDesc.split(/\r?\n/)) {
    const cleanLine = line.trim();
    if (!cleanLine) continue;
    const p = doc.createElement('p');
    p.textContent = cleanLine;
    descEl.appendChild(p);
  }
  noteContainer.appendChild(descEl);
}

export const xiaohongshuAdapter: SiteAdapter = {
  id: 'xiaohongshu',
  name: 'xiaohongshu',
  match: (url) => {
    const host = url.hostname.toLowerCase();
    const isXhsHost = host === 'xiaohongshu.com' || host.endsWith('.xiaohongshu.com');
    if (!isXhsHost) return false;
    return url.pathname.startsWith('/explore/') || url.pathname.startsWith('/discovery/item/');
  },
  contentSelector: '#noteContainer',
  removeSelectors: [
    '.author',
    '.author-container',
    '.comments-el',
    '.note-detail-follow-btn',
    '.follow-button',
    '.arrow-controller',
    '#pagination-teleport-container',
    '.slider-pagination-container',
    '.fraction',
    '#copy-img-guide',
    '.engage-bar',
    '.tips-el',
    '.bottom-container',
    '.swiper-slide-duplicate',
    '.login-modal',
    '.reds-mask',
    '[class*="login-modal"]',
  ],
  metaSelectors: {
    title: '#detail-title',
    author: '.author .username',
    published: '.bottom-container .date',
  },
  preprocess(doc, req: CleanRequest) {
    const xhsHints = (req.mediaHints ?? []).filter((h) => h.provider === 'xiaohongshu');
    const description = req.metaHints?.description?.trim();
    let noteContainer = doc.querySelector('#noteContainer');
    if (!noteContainer && (xhsHints.length > 0 || description)) {
      const host = doc.body ?? doc.documentElement;
      if (!host) return;
      noteContainer = doc.createElement('div');
      noteContainer.setAttribute('id', 'noteContainer');
      host.prepend(noteContainer);
    }
    if (!noteContainer) return;

    for (const noise of Array.from(
      noteContainer.querySelectorAll(
        '.swiper-slide-duplicate, .login-modal, .reds-mask, [class*="login-modal"]',
      ),
    )) {
      noise.remove();
    }

    if (xhsHints.length > 0) {
      for (const wrapper of Array.from(
        noteContainer.querySelectorAll('.media-container, .carousel, .note-slider, .swiper'),
      )) {
        wrapper.remove();
      }
      const mediaWrapper = doc.createElement('div');
      mediaWrapper.setAttribute('class', 'clipopo-xhs-media');
      for (const hint of xhsHints) {
        if (hint.kind === 'video') {
          const video = doc.createElement('video');
          video.setAttribute('src', hint.url);
          if (hint.posterUrl) video.setAttribute('poster', hint.posterUrl);
          video.setAttribute('title', hint.title || '小红书视频');
          mediaWrapper.appendChild(video);
        } else {
          const p = doc.createElement('p');
          const img = doc.createElement('img');
          img.setAttribute('src', hint.url);
          if (hint.alt) img.setAttribute('alt', hint.alt);
          p.appendChild(img);
          mediaWrapper.appendChild(p);
        }
      }
      noteContainer.prepend(mediaWrapper);
    } else {
      rescueSwiperBgImages(doc, noteContainer);
    }

    appendDescriptionIfMissing(doc, noteContainer, description);
  },
  extractMetadata(doc, req): Partial<ClipDocMeta> {
    return {
      title: textBySelector(doc, '#detail-title') ?? req.metaHints?.title,
      author: textBySelector(doc, '.author .username') ?? req.metaHints?.author,
      published: textBySelector(doc, '.bottom-container .date') ?? req.metaHints?.published,
    };
  },
};
