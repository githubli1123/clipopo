import { docJsonToMdast } from './doc-to-mdast.js';
import { mdastToDocJson } from './mdast-to-doc.js';
import { parseMarkdown, stringifyMdast } from './processor.js';
import { normalizeMdast } from './callout-transform.js';
import type { DocNode, MarkdownHeading, MdNode } from './types.js';

export type { DocNode, DocMark, MarkdownHeading, MdNode } from './types.js';

const MDAST_CACHE_LIMIT = 8;
const mdastCache = new Map<string, MdNode>();

/**
 * Markdown → mdast（含 callout 归一化）。带小型缓存：
 * 阅读器、目录、编辑器加载可共享同一次解析结果。
 */
export function parseMarkdownToMdast(markdown: string): MdNode {
  const cached = mdastCache.get(markdown);
  if (cached) {
    return cached;
  }
  const tree = normalizeMdast(parseMarkdown(markdown));
  if (mdastCache.size >= MDAST_CACHE_LIMIT) {
    const oldest = mdastCache.keys().next().value;
    if (typeof oldest === 'string') {
      mdastCache.delete(oldest);
    }
  }
  mdastCache.set(markdown, tree);
  return tree;
}

/** Markdown → ProseMirror 文档 JSON（结构合法由构造保证，无需二次 sanitize）。 */
export function markdownToDocJson(markdown: string): DocNode {
  const tree = parseMarkdownToMdast(markdown);
  return mdastToDocJson(tree, markdown);
}

/** ProseMirror 文档 JSON → Markdown（remark-stringify 规范输出）。 */
export function docJsonToMarkdown(doc: DocNode): string {
  return stringifyMdast(docJsonToMdast(doc));
}

function inlineTextOfDoc(nodes: readonly DocNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text') {
        return node.text ?? '';
      }
      if (node.type === 'inlineImage') {
        return '';
      }
      return inlineTextOfDoc(node.content ?? []);
    })
    .join('');
}

function collectHeadings(nodes: readonly DocNode[], out: MarkdownHeading[]): void {
  for (const node of nodes) {
    if (node.type === 'heading') {
      const level = Number(node.attrs?.['level'] ?? 0);
      if (level >= 1 && level <= 3) {
        out.push({
          id: `heading-${out.length}`,
          level,
          text: inlineTextOfDoc(node.content ?? []).trim(),
        });
      }
    }
    if (node.content) {
      collectHeadings(node.content, out);
    }
  }
}

/**
 * 从 ProseMirror 文档 JSON 提取 H1–H3 目录。
 * 遍历顺序与阅读器渲染顺序一致，`heading-N` id 两端共用。
 */
export function extractHeadingsFromDocJson(doc: DocNode): readonly MarkdownHeading[] {
  const headings: MarkdownHeading[] = [];
  collectHeadings(doc.content ?? [], headings);
  return headings;
}

export function extractHeadingsFromMarkdown(markdown: string): readonly MarkdownHeading[] {
  return extractHeadingsFromDocJson(markdownToDocJson(markdown));
}
