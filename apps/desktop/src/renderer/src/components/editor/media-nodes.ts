import { mergeAttributes, Node, ReactNodeViewRenderer, type NodeConfig } from '@tiptap/react';
import type { DOMOutputSpec } from '@tiptap/pm/model';
import {
  isSafeEditorLinkUrl,
  normalizeMediaSrc,
  parseMediaRefId,
  resolveBlobImageSrc,
} from '../../utils/markdown.js';
import { ClipopoMediaNodeView } from './ClipopoMediaNodeView.js';

function mediaAttrs(): Record<string, unknown> {
  return {
    src: { default: null },
    alt: { default: null },
    title: { default: null },
  };
}

function parseHtmlMediaAttrs(el: HTMLElement): false | Record<string, unknown> {
  const src = normalizeMediaSrc(
    el.getAttribute('data-clipopo-media-src') ?? el.getAttribute('src'),
  );
  if (!src) {
    return false;
  }
  return {
    src,
    alt: el.getAttribute('alt') || null,
    title: el.getAttribute('title') || null,
  };
}

function renderMediaDom(HTMLAttributes: Record<string, unknown>): DOMOutputSpec {
  const rawSrc = HTMLAttributes['src'];
  const normalized = normalizeMediaSrc(typeof rawSrc === 'string' ? rawSrc : null);
  if (!normalized) {
    return ['span', { class: 'prose-media-missing' }, '无效媒体链接'];
  }
  if (parseMediaRefId(normalized)) {
    const alt = typeof HTMLAttributes['alt'] === 'string' ? HTMLAttributes['alt'] : '';
    const title = typeof HTMLAttributes['title'] === 'string' ? HTMLAttributes['title'] : undefined;
    return [
      'span',
      {
        class: 'prose-media-placeholder',
        'data-clipopo-media-src': normalized,
        ...(alt ? { 'data-alt': alt } : {}),
        ...(title ? { title } : {}),
      },
      alt || normalized,
    ];
  }
  const resolvedSrc = resolveBlobImageSrc(normalized);
  if (!resolvedSrc) {
    return ['span', { class: 'prose-media-missing' }, '无效媒体链接'];
  }
  return [
    'img',
    mergeAttributes(HTMLAttributes, {
      src: resolvedSrc,
      'data-clipopo-media-src': normalized,
    }),
  ];
}

/** 行内图片：`![alt](src)` 出现在文本流中，可挂 link mark（支持可点击图片）。 */
export function createInlineImageNode(withReactView: boolean): Node {
  const config: NodeConfig = {
    name: 'inlineImage',
    inline: true,
    group: 'inline',
    atom: true,
    draggable: true,
    selectable: true,

    addAttributes() {
      return mediaAttrs();
    },

    parseHTML() {
      return [
        {
          tag: 'span[data-clipopo-media-src]',
          getAttrs: (el) => (el instanceof HTMLElement ? parseHtmlMediaAttrs(el) : false),
        },
        {
          tag: 'img[src]',
          getAttrs: (el) => (el instanceof HTMLElement ? parseHtmlMediaAttrs(el) : false),
        },
      ];
    },

    renderHTML({ HTMLAttributes }) {
      return renderMediaDom(HTMLAttributes as Record<string, unknown>);
    },
  };

  if (withReactView) {
    config.addNodeView = () => ReactNodeViewRenderer(ClipopoMediaNodeView);
  }

  return Node.create(config);
}

/** 块级媒体卡片：独立成段的图片与所有 `media://` 实况/视频/音频/嵌入卡片。 */
export function createMediaBlockNode(withReactView: boolean): Node {
  const config: NodeConfig = {
    name: 'mediaBlock',
    group: 'block',
    atom: true,
    draggable: true,
    selectable: true,
    defining: true,

    addAttributes() {
      return { ...mediaAttrs(), href: { default: null } };
    },

    parseHTML() {
      return [
        {
          tag: 'div[data-clipopo-media-src]',
          getAttrs: (el) => {
            if (!(el instanceof HTMLElement)) {
              return false;
            }
            const base = parseHtmlMediaAttrs(el);
            if (!base) {
              return false;
            }
            const rawHref = el.getAttribute('data-href')?.trim() ?? '';
            return {
              ...base,
              href: rawHref && isSafeEditorLinkUrl(rawHref) ? rawHref : null,
            };
          },
        },
      ];
    },

    renderHTML({ node, HTMLAttributes }) {
      const rawSrc: unknown = node.attrs['src'];
      const normalized = normalizeMediaSrc(typeof rawSrc === 'string' ? rawSrc : null);
      if (!normalized) {
        return ['div', { class: 'prose-media-missing' }, '无效媒体链接'];
      }
      const rawHref: unknown = node.attrs['href'];
      const safeHref =
        typeof rawHref === 'string' && rawHref.trim() && isSafeEditorLinkUrl(rawHref.trim())
          ? rawHref.trim()
          : null;
      return [
        'div',
        mergeAttributes(HTMLAttributes, {
          'data-clipopo-media-src': normalized,
          ...(safeHref ? { 'data-href': safeHref } : {}),
        }),
        renderMediaDom(HTMLAttributes as Record<string, unknown>),
      ];
    },
  };

  if (withReactView) {
    config.addNodeView = () => ReactNodeViewRenderer(ClipopoMediaNodeView);
  }

  return Node.create(config);
}
