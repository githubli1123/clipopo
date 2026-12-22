import { markdownToDocJson, type DocNode } from '../../markdown-codec/index.js';

const SINGLE_DETAILS_RE =
  /^\s*<details(?:\s+[^>]*)?>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>\s*$/i;
const OPEN_DETAILS_RE = /^\s*<details(?:\s+[^>]*)?>\s*<summary>([\s\S]*?)<\/summary>\s*$/i;
const CLOSE_DETAILS_RE = /^\s*<\/details>\s*$/i;

export type GroupedReaderBlock =
  | { readonly kind: 'node'; readonly node: DocNode; readonly key: number }
  | {
      readonly kind: 'details';
      readonly summary: string;
      readonly bodyNodes: readonly DocNode[];
      readonly key: number;
    };

function rawValue(node: DocNode): string {
  const value = node.attrs?.['value'];
  return typeof value === 'string' ? value : '';
}

function unescapeSummary(raw: string): string {
  return (
    raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim() || '展开详情'
  );
}

export function groupDetailsBlocks(nodes: readonly DocNode[]): GroupedReaderBlock[] {
  const out: GroupedReaderBlock[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) continue;
    if (node.type === 'rawMarkdownBlock') {
      const raw = rawValue(node);
      const single = SINGLE_DETAILS_RE.exec(raw);
      if (single?.[1] !== undefined) {
        const inner = markdownToDocJson((single[2] ?? '').trim()).content ?? [];
        out.push({
          kind: 'details',
          summary: unescapeSummary(single[1]),
          bodyNodes: inner,
          key: i,
        });
        continue;
      }
      const open = OPEN_DETAILS_RE.exec(raw);
      const closeIdx =
        open?.[1] !== undefined
          ? nodes.findIndex(
              (c, idx) =>
                idx > i && c.type === 'rawMarkdownBlock' && CLOSE_DETAILS_RE.test(rawValue(c)),
            )
          : -1;
      if (open?.[1] !== undefined && closeIdx > i) {
        out.push({
          kind: 'details',
          summary: unescapeSummary(open[1]),
          bodyNodes: nodes.slice(i + 1, closeIdx),
          key: i,
        });
        i = closeIdx;
        continue;
      }
    }
    out.push({ kind: 'node', node, key: i });
  }
  return out;
}
