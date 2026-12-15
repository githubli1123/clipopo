import type { ClipDocMeta } from '@clipopo/shared';
import type { SiteAdapter } from '../types.js';

function textBySelector(doc: Document, selector: string): string | undefined {
  try {
    const text = doc.querySelector(selector)?.textContent?.trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

export const weixinAdapter: SiteAdapter = {
  id: 'weixin',
  name: 'weixin',
  match: (url) => url.hostname.toLowerCase() === 'mp.weixin.qq.com',
  contentSelector: '#js_content',
  removeSelectors: [
    '#js_pc_qr_code',
    '.qr_code_pc',
    '#js_profile_qrcode',
    '.rich_media_tool',
    '.js_underline_link_tooltip',
  ],
  preprocess(doc) {
    for (const img of Array.from(doc.querySelectorAll('#js_content img[data-src]'))) {
      const dataSrc = img.getAttribute('data-src')?.trim();
      if (dataSrc) {
        img.setAttribute('src', dataSrc);
      }
    }
  },
  extractMetadata(doc): Partial<ClipDocMeta> {
    return {
      title: textBySelector(doc, '#activity-name'),
      author: textBySelector(doc, '#js_name') ?? textBySelector(doc, '.rich_media_meta_nickname'),
      published: textBySelector(doc, '#publish_time'),
    };
  },
};

export const zhihuAdapter: SiteAdapter = {
  id: 'zhihu',
  name: 'zhihu',
  match: (url) => url.hostname.toLowerCase() === 'zhuanlan.zhihu.com',
  contentSelector: '.Post-RichTextContainer',
  removeSelectors: [
    '.Post-SideActions',
    '.Post-Side-Topics',
    '.FollowButton',
    '.ContentItem-actions',
    '.Post-Detail-Recommendations',
    '.RichText-LinkCardContainer .LinkCard-backdrop',
  ],
  preprocess(doc) {
    for (const img of Array.from(doc.querySelectorAll('.Post-RichTextContainer img'))) {
      const actual =
        img.getAttribute('data-actualsrc')?.trim() || img.getAttribute('data-original')?.trim();
      if (actual) {
        img.setAttribute('src', actual);
      }
    }
  },
  extractMetadata(doc): Partial<ClipDocMeta> {
    return {
      title: textBySelector(doc, '.Post-Title'),
      author: textBySelector(doc, '.AuthorInfo-name'),
    };
  },
};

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
  ],
  metaSelectors: {
    title: '#detail-title',
    author: '.author .username',
    published: '.bottom-container .date',
  },
  extractMetadata(doc): Partial<ClipDocMeta> {
    return {
      title: textBySelector(doc, '#detail-title'),
      author: textBySelector(doc, '.author .username'),
      published: textBySelector(doc, '.bottom-container .date'),
    };
  },
};

export const BUILTIN_SITE_ADAPTERS: readonly SiteAdapter[] = [
  weixinAdapter,
  zhihuAdapter,
  xiaohongshuAdapter,
];
