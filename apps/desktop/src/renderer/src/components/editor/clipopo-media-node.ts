import { mergeAttributes, Node, ReactNodeViewRenderer, type NodeConfig } from '@tiptap/react';
import { parseMediaRefId, resolveBlobImageSrc } from '../../utils/markdown.js';
import { ClipopoMediaNodeView } from './ClipopoMediaNodeView.js';

const BLOB_SHA256_RE = /^blob:\/\/([0-9a-f]{64})$/i;
const CLIPOPO_BLOB_SHA256_RE = /^clipopo-blob:\/\/(?:blob\/)?([0-9a-f]{64})\/?$/i;

export function normalizeMediaNodeSrc(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const mediaId = parseMediaRefId(trimmed);
  if (mediaId) {
    return `media://${mediaId}`;
  }
  const blobMatch = BLOB_SHA256_RE.exec(trimmed) ?? CLIPOPO_BLOB_SHA256_RE.exec(trimmed);
  if (blobMatch?.[1]) {
    return `blob://${blobMatch[1].toLowerCase()}`;
  }
  return resolveBlobImageSrc(trimmed) ? trimmed : null;
}

function escapeMarkdownAlt(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').replace(/([[\]])/g, '\\$1');
}

function escapeMarkdownTitle(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').replace(/"/g, '\\"');
}

export function createClipopoMediaNode(withReactView: boolean): Node {
  const config: NodeConfig = {
    name: 'image',
    inline: true,
    group: 'inline',
    atom: true,
    draggable: true,
    selectable: true,

    addAttributes() {
      return {
        src: { default: null },
        alt: { default: null },
        title: { default: null },
      };
    },

    parseHTML() {
      return [
        {
          tag: 'span[data-clipopo-media-src]',
          getAttrs: (el) => {
            if (!(el instanceof HTMLElement)) {
              return false;
            }
            const src = normalizeMediaNodeSrc(el.getAttribute('data-clipopo-media-src'));
            if (!src) {
              return false;
            }
            return {
              src,
              alt: el.getAttribute('data-alt') || null,
              title: el.getAttribute('title') || null,
            };
          },
        },
        {
          tag: 'img[src]',
          getAttrs: (el) => {
            if (!(el instanceof HTMLElement)) {
              return false;
            }
            const src = normalizeMediaNodeSrc(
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
          },
        },
      ];
    },

    renderHTML({ HTMLAttributes }) {
      const normalized = normalizeMediaNodeSrc(HTMLAttributes['src']);
      if (!normalized) {
        return ['span', { class: 'prose-media-missing' }, '无效媒体链接'];
      }
      if (parseMediaRefId(normalized)) {
        const alt = typeof HTMLAttributes['alt'] === 'string' ? HTMLAttributes['alt'] : '';
        const title =
          typeof HTMLAttributes['title'] === 'string' ? HTMLAttributes['title'] : undefined;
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
    },

    markdownTokenName: 'image',

    parseMarkdown(token) {
      const safeSrc = normalizeMediaNodeSrc(token['href']);
      if (!safeSrc) {
        return [];
      }
      return {
        type: 'image',
        attrs: {
          src: safeSrc,
          alt: typeof token.text === 'string' && token.text.length > 0 ? token.text : null,
          title:
            typeof token['title'] === 'string' && token['title'].length > 0 ? token['title'] : null,
        },
      };
    },

    renderMarkdown(node) {
      const safeSrc = normalizeMediaNodeSrc(node.attrs?.['src']);
      if (!safeSrc) {
        return '';
      }
      const rawAlt = typeof node.attrs?.['alt'] === 'string' ? node.attrs['alt'] : '';
      const rawTitle = typeof node.attrs?.['title'] === 'string' ? node.attrs['title'] : '';
      const titlePart = rawTitle ? ` "${escapeMarkdownTitle(rawTitle)}"` : '';
      return `![${escapeMarkdownAlt(rawAlt)}](${safeSrc}${titlePart})`;
    },
  };

  if (withReactView) {
    config.addNodeView = () => ReactNodeViewRenderer(ClipopoMediaNodeView);
  }

  return Node.create(config);
}
