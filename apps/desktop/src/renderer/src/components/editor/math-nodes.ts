import { InputRule, Node, ReactNodeViewRenderer, type NodeConfig } from '@tiptap/react';
import { MathNodeView } from './MathNodeView.js';

const BLOCK_MATH_RE = /^\$\$(?:[ \t]*\n)?([\s\S]+?)(?:\n[ \t]*)?\$\$[ \t]*(?:\n+|$)/;
const INLINE_MATH_RE = /^\$(?!\$|\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/;
const INLINE_MATH_INPUT_RE = /(?:^|\s)\$(?!\$|\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)$/;

export function createInlineMathNode(withReactView: boolean): Node {
  const config: NodeConfig = {
    name: 'inlineMath',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,

    addAttributes() {
      return {
        latex: { default: '' },
      };
    },

    parseHTML() {
      return [
        {
          tag: 'span[data-type="inline-math"]',
          getAttrs: (el) => {
            if (!(el instanceof HTMLElement)) return false;
            return { latex: el.getAttribute('data-latex') ?? '' };
          },
        },
      ];
    },

    renderHTML({ node }) {
      const latex = typeof node.attrs['latex'] === 'string' ? node.attrs['latex'] : '';
      return ['span', { 'data-type': 'inline-math', 'data-latex': latex }, `$${latex}$`];
    },

    markdownTokenName: 'inlineMath',

    markdownTokenizer: {
      name: 'inlineMath',
      level: 'inline',
      start(src) {
        return src.indexOf('$');
      },
      tokenize(src) {
        const match = INLINE_MATH_RE.exec(src);
        if (!match?.[1]) {
          return undefined;
        }
        return {
          type: 'inlineMath',
          raw: match[0],
          latex: match[1].trim(),
        };
      },
    },

    parseMarkdown(token) {
      const rawLatex = typeof token['latex'] === 'string' ? token['latex'].trim() : '';
      if (!rawLatex) {
        return [];
      }
      return {
        type: 'inlineMath',
        attrs: { latex: rawLatex },
      };
    },

    renderMarkdown(node) {
      const latex = typeof node.attrs?.['latex'] === 'string' ? node.attrs['latex'].trim() : '';
      return latex ? `$${latex}$` : '';
    },

    addInputRules() {
      return [
        new InputRule({
          find: INLINE_MATH_INPUT_RE,
          handler: ({ state, range, match }) => {
            const latex = match[1]?.trim();
            if (!latex) {
              return;
            }
            const prefixSpace = match[0].startsWith(' ') ? 1 : 0;
            const from = range.from + prefixSpace;
            state.tr.replaceWith(from, range.to, this.type.create({ latex }));
          },
        }),
      ];
    },
  };

  if (withReactView) {
    config.addNodeView = () => ReactNodeViewRenderer(MathNodeView);
  }

  return Node.create(config);
}

export function createBlockMathNode(withReactView: boolean): Node {
  const config: NodeConfig = {
    name: 'blockMath',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,

    addAttributes() {
      return {
        latex: { default: '' },
      };
    },

    parseHTML() {
      return [
        {
          tag: 'div[data-type="block-math"]',
          getAttrs: (el) => {
            if (!(el instanceof HTMLElement)) return false;
            return { latex: el.getAttribute('data-latex') ?? '' };
          },
        },
      ];
    },

    renderHTML({ node }) {
      const latex = typeof node.attrs['latex'] === 'string' ? node.attrs['latex'] : '';
      return ['div', { 'data-type': 'block-math', 'data-latex': latex }, `$$\n${latex}\n$$`];
    },

    markdownTokenName: 'blockMath',

    markdownTokenizer: {
      name: 'blockMath',
      level: 'block',
      start(src) {
        return src.indexOf('$$');
      },
      tokenize(src) {
        const match = BLOCK_MATH_RE.exec(src);
        if (!match?.[1]) {
          return undefined;
        }
        return {
          type: 'blockMath',
          raw: match[0],
          latex: match[1].trim(),
        };
      },
    },

    parseMarkdown(token) {
      const rawLatex = typeof token['latex'] === 'string' ? token['latex'].trim() : '';
      if (!rawLatex) {
        return [];
      }
      return {
        type: 'blockMath',
        attrs: { latex: rawLatex },
      };
    },

    renderMarkdown(node) {
      const latex = typeof node.attrs?.['latex'] === 'string' ? node.attrs['latex'].trim() : '';
      return latex ? `$$\n${latex}\n$$` : '';
    },
  };

  if (withReactView) {
    config.addNodeView = () => ReactNodeViewRenderer(MathNodeView);
  }

  return Node.create(config);
}
