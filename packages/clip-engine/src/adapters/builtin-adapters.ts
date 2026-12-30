import { CAPTURE_DOM_ATTRS } from '@clipopo/shared';
import type { SiteAdapter } from '../types.js';
import {
  extractCssBackgroundImageUrls,
  isPlaceholderOrEmpty,
  parseInlinePixelDim,
} from './dom-helpers.js';
import { xiaohongshuAdapter } from './xiaohongshu-adapter.js';

export { xiaohongshuAdapter };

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
  postprocess(root) {
    // WeChat gives consecutive, unrelated images the same placeholder caption.
    for (const image of Array.from(root.querySelectorAll('img[alt="图片"]'))) {
      image.removeAttribute('alt');
    }
    // Defuddle discards headings without text, including their inline images.
    for (const heading of Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6'))) {
      if (heading.textContent?.trim() || !heading.querySelector('img')) continue;
      const paragraph = root.ownerDocument.createElement('p');
      paragraph.append(...Array.from(heading.childNodes));
      heading.replaceWith(paragraph);
    }
  },
};

export function removeOpenAiRelatedPosts(doc: Document, url: URL): void {
  if (url.hostname !== 'openai.com' || !/^\/(?:[a-z-]+\/)?index\//i.test(url.pathname)) return;
  // The related-post carousel sits inside the article, after the author section.
  const footer = doc.querySelector('main article > section + div:last-child');
  if (
    footer?.querySelector('h2') &&
    footer.querySelector('a[href$="/news/"]') &&
    footer.querySelectorAll('a[href*="/index/"]').length >= 2
  ) {
    footer.remove();
  }
}

export const zhihuAdapter: SiteAdapter = {
  id: 'zhihu',
  preprocess(doc) {
    for (const img of Array.from(doc.querySelectorAll('.Post-RichTextContainer img'))) {
      const actual =
        img.getAttribute('data-actualsrc')?.trim() || img.getAttribute('data-original')?.trim();
      if (actual && isPlaceholderOrEmpty(img.getAttribute('src'))) {
        img.setAttribute('src', actual);
      }
    }
  },
};

export const BUILTIN_SITE_ADAPTERS: readonly SiteAdapter[] = [
  weixinAdapter,
  zhihuAdapter,
  xiaohongshuAdapter,
];
