import type { Processor } from 'unified';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
import { normalizeCalloutType } from '../components/editor/callout-node.js';
import { strOf, type MdNode, type ToMarkdownState } from './types.js';

type CustomHandler = (node: MdNode, parent: MdNode | undefined, state: ToMarkdownState) => string;

function calloutToMarkdown(
  node: MdNode,
  _parent: MdNode | undefined,
  state: ToMarkdownState,
): string {
  const calloutType = normalizeCalloutType(strOf(node['calloutType'])).toUpperCase();
  const title = strOf(node['title']).trim();
  const header = title ? `> [!${calloutType}] ${title}` : `> [!${calloutType}]`;
  const body = state.containerFlow(node).replace(/\n+$/, '');
  if (!body.trim()) {
    return header;
  }
  const quoted = body
    .split('\n')
    .map((line) => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n');
  return `${header}\n${quoted}`;
}

function wrapHandler(open: string, close: string, phrasing: boolean): CustomHandler {
  return (node: MdNode, _parent: MdNode | undefined, state: ToMarkdownState): string => {
    const inner = phrasing
      ? state.containerPhrasing(node, { before: open, after: close })
      : state.containerFlow(node);
    return `${open}${inner}${close}`;
  };
}

const CUSTOM_HANDLERS: Readonly<Record<string, CustomHandler>> = {
  inlineMath: (node) => `$${strOf(node['value'])}$`,
  clipopoCallout: calloutToMarkdown,
  clipopoHighlight: wrapHandler('==', '==', true),
  clipopoSub: wrapHandler('<sub>', '</sub>', true),
  clipopoSup: wrapHandler('<sup>', '</sup>', true),
  clipopoRawBlock: (node) => strOf(node['value']),
  clipopoFootnoteRef: (node) => strOf(node['value']),
};

function attachSerializer(this: Processor): void {
  const data = this.data();
  const existing = data.toMarkdownExtensions ?? [];
  data.toMarkdownExtensions = [...existing, { handlers: CUSTOM_HANDLERS }];
}

/**
 * 全局唯一的 remark 处理器：parse（markdown → mdast）与 stringify（mdast → markdown）
 * 都复用同一实例，unified 处理器本身无状态、可重复调用，杜绝旧 @tiptap/markdown
 * 反复向全局 marked 单例注册 tokenizer 的泄漏问题。
 *
 * remark-math 关闭 singleDollarTextMath：单 `$` 行内公式由本 codec 按严格守卫
 * （见 mdast-to-doc 的 STRICT_INLINE_MATH_RE）从文本节点切分，既保留 `$x^2$`
 * 支持，又避免 `$100 and $200` 被误判为公式、且普通文本中的 `$` 不被转义。
 */
export const markdownProcessor = unified()
  .use(remarkParse)
  .use(remarkStringify, { bullet: '-' })
  .use(remarkGfm)
  .use(remarkMath, { singleDollarTextMath: false })
  .use(remarkFrontmatter)
  .use(attachSerializer);

export function parseMarkdown(markdown: string): MdNode {
  return markdownProcessor.parse(markdown) as unknown as MdNode;
}

/**
 * mdast-util-to-markdown 对 `&后跟字母/#` 的位置保守转义为 `\&`（防字符引用）。
 * 仅当后面不构成 `[A-Za-z#][A-Za-z0-9]*;` 实体形态时，把 `\&` 还原为 `&`，
 * 既避免普通文本（如 `AT&T`）被反斜杠污染，又不会凭空制造实体。
 */
const ESCAPED_AMP_RE = /\\&(?![A-Za-z#][A-Za-z0-9]*;)/g;

export function stringifyMdast(root: MdNode): string {
  const out = markdownProcessor.stringify(root as unknown as never);
  return out.replace(ESCAPED_AMP_RE, '&');
}
