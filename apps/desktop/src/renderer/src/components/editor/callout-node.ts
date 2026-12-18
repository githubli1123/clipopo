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
  };

  if (withReactView) {
    config.addNodeView = () => ReactNodeViewRenderer(CalloutNodeView);
  }

  return Node.create(config);
}
