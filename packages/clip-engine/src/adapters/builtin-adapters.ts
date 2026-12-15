import { CAPTURE_DOM_ATTRS, type ClipDocMeta } from '@clipopo/shared';
import type { SiteAdapter } from '../types.js';

function textBySelector(doc: Document, selector: string): string | undefined {
  try {
    const text = doc.querySelector(selector)?.textContent?.trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

function isPlaceholderOrEmpty(src: string | null): boolean {
  const trimmed = (src ?? '').trim();
  return !trimmed || /^(data:|blob:)/i.test(trimmed);
}

function extractCssBackgroundImageUrls(rawStyle: string | null): string[] {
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

function parseInlinePixelDim(rawStyle: string, prop: 'width' | 'height'): number | undefined {
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`, 'i').exec(rawStyle);
  if (!m?.[1]) return undefined;
  const n = Number.parseFloat(m[1]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function stripWeixinHiddenStyles(contentRoot: Element): void {
  const targets = [
    contentRoot,
    ...Array.from(contentRoot.querySelectorAll('section, p, div, span, img')),
  ];
  for (const el of targets) {
    const style = el.getAttribute('style');
    if (!style) continue;
    if (/(?:^|;)\s*(?:visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?)\s*(?:;|$)/i.test(style)) {
      const cleaned = style
        .replace(/(?:^|;)\s*visibility\s*:\s*hidden\s*(?=;|$)/gi, '')
        .replace(/(?:^|;)\s*opacity\s*:\s*0(?:\.0+)?\s*(?=;|$)/gi, '')
        .replace(/^;|;$/g, '')
        .trim();
      if (cleaned) {
        el.setAttribute('style', cleaned);
      } else {
        el.removeAttribute('style');
      }
    }
  }
}

function rescueWeixinSvgAndBgImages(doc: Document, contentRoot: Element): void {
  for (const svg of Array.from(contentRoot.querySelectorAll('svg'))) {
    const urls = new Set(extractCssBackgroundImageUrls(svg.getAttribute('style')));
    for (const imgChild of Array.from(svg.querySelectorAll('image'))) {
      const href =
        imgChild.getAttribute('href') ||
        imgChild.getAttribute('xlink:href') ||
        imgChild.getAttribute('data-src');
      if (href && /^https?:\/\//i.test(href.trim())) {
        urls.add(href.trim());
      }
    }
    if (urls.size > 0) {
      const p = doc.createElement('p');
      for (const u of urls) {
        const img = doc.createElement('img');
        img.setAttribute('src', u);
        p.appendChild(img);
      }
      svg.replaceWith(p);
    }
  }

  for (const box of Array.from(contentRoot.querySelectorAll('section, div, span'))) {
    if (box.querySelector('img, video, iframe')) continue;
    const rawStyle = box.getAttribute('style') ?? '';
    if (!rawStyle || /background-repeat\s*:\s*repeat\b/i.test(rawStyle)) continue;
    const w = parseInlinePixelDim(rawStyle, 'width');
    const h = parseInlinePixelDim(rawStyle, 'height');
    if (w !== undefined && h !== undefined && w <= 32 && h <= 32) continue;
    if ((box.textContent ?? '').trim().length > 0) continue;

    const bgUrls = extractCssBackgroundImageUrls(rawStyle);
    const dataBackSrc = box.getAttribute('data-backsrc')?.trim();
    const candidates = [
      ...bgUrls,
      ...(dataBackSrc && /^https?:\/\//i.test(dataBackSrc) ? [dataBackSrc] : []),
    ];
    for (const u of new Set(candidates)) {
      const img = doc.createElement('img');
      img.setAttribute('src', u);
      box.appendChild(img);
    }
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
    const contentRoot = doc.querySelector('#js_content');
    if (!contentRoot) return;

    stripWeixinHiddenStyles(contentRoot);
    rescueWeixinSvgAndBgImages(doc, contentRoot);

    for (const img of Array.from(contentRoot.querySelectorAll('img'))) {
      const frozen = img.getAttribute(CAPTURE_DOM_ATTRS.src)?.trim();
      const lazy = img.getAttribute('data-src')?.trim() || img.getAttribute('data-backsrc')?.trim();
      const candidate =
        frozen && !isPlaceholderOrEmpty(frozen)
          ? frozen
          : lazy && !isPlaceholderOrEmpty(lazy)
            ? lazy
            : null;
      if (candidate && isPlaceholderOrEmpty(img.getAttribute('src'))) {
        img.setAttribute('src', candidate);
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
      if (actual && isPlaceholderOrEmpty(img.getAttribute('src'))) {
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
