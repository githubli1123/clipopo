import { normalizeCalloutType } from '../components/editor/callout-node.js';
import { childrenOf, type MdNode } from './types.js';

const CALLOUT_HEAD_RE = /^\[!([A-Za-z]+)\][ \t]*([^\n]*)/;

interface ExtractedCallout {
  readonly calloutType: string;
  readonly title: string | null;
  readonly children: readonly MdNode[];
}

/**
 * 将 `> [!NOTE] 标题` 形式的 blockquote 识别为 callout。
 * 标题取标记后同一行的纯文本（与旧 marked tokenizer 行为一致），
 * 首段剩余内容与其后的兄弟块一起成为 callout 正文。
 */
function extractCallout(blockquote: MdNode): ExtractedCallout | null {
  const quoteChildren = childrenOf(blockquote);
  const first = quoteChildren[0];
  if (!first || first['type'] !== 'paragraph') {
    return null;
  }
  const firstChildren = childrenOf(first);
  const firstText = firstChildren[0];
  if (!firstText || firstText['type'] !== 'text') {
    return null;
  }
  const value = typeof firstText['value'] === 'string' ? firstText['value'] : '';
  const match = CALLOUT_HEAD_RE.exec(value);
  if (!match?.[1]) {
    return null;
  }

  const consumed = match[0].length;
  const rawType = match[1];
  const inlineTitle = (match[2] ?? '').trim();
  const rest = value.slice(consumed);
  const newlineIndex = rest.indexOf('\n');
  const restOfFirstLine = newlineIndex >= 0 ? rest.slice(0, newlineIndex) : rest;
  const restAfterFirstLine = newlineIndex >= 0 ? rest.slice(newlineIndex + 1) : '';
  const title = `${inlineTitle} ${restOfFirstLine}`.trim() || null;

  const bodyFirstParagraphChildren: MdNode[] = [];
  if (restAfterFirstLine.length > 0) {
    bodyFirstParagraphChildren.push({ type: 'text', value: restAfterFirstLine });
  }
  bodyFirstParagraphChildren.push(...firstChildren.slice(1));

  const calloutChildren: MdNode[] = [];
  if (bodyFirstParagraphChildren.length > 0) {
    calloutChildren.push({ type: 'paragraph', children: bodyFirstParagraphChildren });
  }
  calloutChildren.push(...quoteChildren.slice(1));

  return {
    calloutType: normalizeCalloutType(rawType),
    title,
    children: calloutChildren,
  };
}

/**
 * mdast 归一化：把 `> [!NOTE]` 形式的 blockquote 替换为 `clipopoCallout` 节点。
 * 返回新树（路径拷贝），不修改入参，保证缓存的解析结果可安全复用。
 */
export function normalizeMdast(root: MdNode): MdNode {
  return walkNode(root);
}

function walkNode(node: MdNode): MdNode {
  const children = node['children'];
  if (!Array.isArray(children)) {
    return node;
  }
  const mapped = (children as readonly MdNode[]).map(walkNode);
  if (node['type'] === 'blockquote') {
    const callout = extractCallout(node);
    if (callout) {
      // 正文必须是剥离 marker 后重建的 children（含其余兄弟块），
      // 且其中原始节点仍需递归归一化（嵌套 callout 等）。
      return {
        type: 'clipopoCallout',
        calloutType: callout.calloutType,
        title: callout.title,
        children: callout.children.map(walkNode),
      };
    }
  }
  return mapped === children ? node : { ...node, children: mapped };
}
