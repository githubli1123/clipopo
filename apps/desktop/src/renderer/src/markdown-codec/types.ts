/**
 * markdown-codec 内部共享类型：
 * - `MdNode`：remark/mdast 语法树的宽松结构视图（含 clipopo 自定义节点）。
 * - `DocNode` / `DocMark`：ProseMirror/Tiptap 文档 JSON 的结构视图。
 * 两个方向（mdast → doc / doc → mdast）的转换器都基于这两种结构视图工作。
 */

export interface MdNode {
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface DocNode {
  readonly type: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly content?: readonly DocNode[];
  readonly marks?: readonly DocMark[];
  readonly text?: string;
}

export interface DocMark {
  readonly type: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
}

export interface MarkdownHeading {
  readonly id: string;
  readonly level: number;
  readonly text: string;
}

/** mdast-util-to-markdown 序列化 state 中，自定义 handler 需要的最小接口。 */
export interface ToMarkdownState {
  containerFlow(node: MdNode): string;
  containerPhrasing(
    node: MdNode,
    info?: { readonly before?: string; readonly after?: string },
  ): string;
}

export function childrenOf(node: MdNode | null | undefined): readonly MdNode[] {
  if (!node) {
    return [];
  }
  const children = node['children'];
  return Array.isArray(children) ? (children as readonly MdNode[]) : [];
}

export function strOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function rawSlice(source: string, node: MdNode, fallback: string): string {
  const position = node['position'] as
    | { readonly start?: { readonly offset?: number }; readonly end?: { readonly offset?: number } }
    | undefined;
  const start = position?.start?.offset;
  const end = position?.end?.offset;
  if (
    typeof start === 'number' &&
    typeof end === 'number' &&
    end >= start &&
    end <= source.length
  ) {
    return source.slice(start, end);
  }
  return fallback;
}
