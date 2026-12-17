import { mergeAttributes, Node, ReactNodeViewRenderer, type NodeConfig } from '@tiptap/react';
import { CalloutNodeView } from './CalloutNodeView.js';

export const CALLOUT_TYPES = [
  'note',
  'info',
  'tip',
  'success',
  'important',
  'warning',
  'question',
  'caution',
  'danger',
  'abstract',
  'example',
  'quote',
] as const;

export type CalloutType = (typeof CALLOUT_TYPES)[number];
export type CalloutTone = 'note' | 'tip' | 'important' | 'warning' | 'danger' | 'neutral';

export const CALLOUT_META: Record<
  CalloutType,
  { readonly label: string; readonly tone: CalloutTone }
> = {
  note: { label: '笔记 Note', tone: 'note' },
  info: { label: '信息 Info', tone: 'note' },
  tip: { label: '提示 Tip', tone: 'tip' },
  success: { label: '成功 Success', tone: 'tip' },
  important: { label: '重要 Important', tone: 'important' },
  warning: { label: '警告 Warning', tone: 'warning' },
  caution: { label: '注意 Caution', tone: 'warning' },
  question: { label: '疑问 Question', tone: 'warning' },
  danger: { label: '危险 Danger', tone: 'danger' },
  abstract: { label: '摘要 Abstract', tone: 'neutral' },
  example: { label: '示例 Example', tone: 'important' },
  quote: { label: '引用 Quote', tone: 'neutral' },
};

const CALLOUT_ALIASES: Readonly<Record<string, CalloutType>> = {
  todo: 'info',
  hint: 'tip',
  check: 'success',
  done: 'success',
  attention: 'warning',
  help: 'question',
  faq: 'question',
  bug: 'danger',
  error: 'danger',
  fail: 'danger',
  failure: 'danger',
  summary: 'abstract',
  tldr: 'abstract',
  cite: 'quote',
};

const CALLOUT_SET = new Set<string>(CALLOUT_TYPES);

export function normalizeCalloutType(raw: unknown): CalloutType {
  if (typeof raw !== 'string') {
    return 'note';
  }
  const lower = raw.trim().toLowerCase();
  if (CALLOUT_SET.has(lower)) {
    return lower as CalloutType;
  }
  return CALLOUT_ALIASES[lower] ?? 'note';
}

const CALLOUT_START_RE = /^>[ \t]*\[![A-Za-z]+\]/m;
const CALLOUT_HEAD_RE = /^>[ \t]*\[!([A-Za-z]+)\][ \t]*([^\n]*)(?:\n|$)/;
const QUOTE_LINE_RE = /^>[ \t]?([^\n]*)(?:\n|$)/;

export function createCalloutNode(withReactView: boolean): Node {
  const config: NodeConfig = {
    name: 'callout',
    group: 'block',
    content: 'block+',
    defining: true,

    addAttributes() {
      return {
        calloutType: { default: 'note' },
        title: { default: null },
      };
    },

    parseHTML() {
      return [
        {
          tag: 'div[data-type="callout"]',
          getAttrs: (el) => {
            if (!(el instanceof HTMLElement)) return false;
            const title = el.getAttribute('data-callout-title')?.trim() || null;
            return {
              calloutType: normalizeCalloutType(el.getAttribute('data-callout-type')),
              title,
            };
          },
        },
      ];
    },

    renderHTML({ node, HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, {
          'data-type': 'callout',
          'data-callout-type': normalizeCalloutType(node.attrs['calloutType']),
          'data-callout-title': typeof node.attrs['title'] === 'string' ? node.attrs['title'] : '',
        }),
        0,
      ];
    },

    markdownTokenName: 'callout',

    markdownTokenizer: {
      name: 'callout',
      level: 'block',
      start(src) {
        const match = CALLOUT_START_RE.exec(src);
        return match ? match.index : -1;
      },
      tokenize(src, _tokens, lexer) {
        const head = CALLOUT_HEAD_RE.exec(src);
        if (!head?.[1]) {
          return undefined;
        }
        let consumed = head[0].length;
        const bodyLines: string[] = [];

        while (consumed < src.length) {
          const slice = src.slice(consumed);
          const lineMatch = QUOTE_LINE_RE.exec(slice);
          if (!lineMatch) {
            break;
          }
          bodyLines.push(lineMatch[1] ?? '');
          consumed += lineMatch[0].length;
        }

        const bodyMd = bodyLines.join('\n').trim();
        return {
          type: 'callout',
          raw: src.slice(0, consumed),
          calloutType: normalizeCalloutType(head[1]),
          title: head[2]?.trim() || null,
          tokens: bodyMd ? lexer.blockTokens(bodyMd) : [],
        };
      },
    },

    parseMarkdown(token, helpers) {
      const childTokens = Array.isArray(token.tokens) ? token.tokens : [];
      const parsedChildren = childTokens.length > 0 ? helpers.parseChildren(childTokens) : [];
      const content = parsedChildren.length > 0 ? parsedChildren : [{ type: 'paragraph' }];
      const rawTitle = typeof token['title'] === 'string' ? token['title'].trim() : '';

      return helpers.createNode(
        'callout',
        {
          calloutType: normalizeCalloutType(token['calloutType']),
          title: rawTitle || null,
        },
        content,
      );
    },

    renderMarkdown(node, helpers) {
      const calloutType = normalizeCalloutType(node.attrs?.['calloutType']).toUpperCase();
      const rawTitle = typeof node.attrs?.['title'] === 'string' ? node.attrs['title'].trim() : '';
      const header = rawTitle ? `> [!${calloutType}] ${rawTitle}` : `> [!${calloutType}]`;
      const body = helpers.renderChildren(node.content ?? [], '\n\n').trimEnd();
      if (!body) {
        return header;
      }
      const quotedBody = body
        .split('\n')
        .map((line) => (line.length > 0 ? `> ${line}` : '>'))
        .join('\n');
      return `${header}\n${quotedBody}`;
    },
  };

  if (withReactView) {
    config.addNodeView = () => ReactNodeViewRenderer(CalloutNodeView);
  }

  return Node.create(config);
}
