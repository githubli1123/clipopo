import { isSafeEditorLinkUrl, normalizeMediaSrc } from '../utils/markdown.js';
import { childrenOf, strOf, type DocMark, type DocNode, type MdNode } from './types.js';

const HIGHLIGHT_RE = /==([^=\n]+)==/g;
const SUB_OPEN_RE = /^<sub>$/i;
const SUP_OPEN_RE = /^<sup>$/i;
const SUB_CLOSE_RE = /^<\/sub>$/i;
const SUP_CLOSE_RE = /^<\/sup>$/i;
const STRICT_INLINE_MATH_RE = /\$(?!\$|\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/g;

function rawSlice(source: string, node: MdNode, fallback: string): string {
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

function linkMark(href: string): DocMark {
  return { type: 'link', attrs: { href } };
}

function withMark(marks: readonly DocMark[], mark: DocMark): readonly DocMark[] {
  return marks.some((existing) => existing.type === mark.type) ? marks : [...marks, mark];
}

function textNode(text: string, marks: readonly DocMark[]): DocNode {
  return { type: 'text', text, ...(marks.length > 0 ? { marks } : {}) };
}

/**
 * 文本节点切分：先按 `==...==` 拆高亮，再在每个片段内按严格守卫拆 `$...$` 行内公式。
 * 守卫规则与旧编辑器一致：`$` 后不接空白/`$`、闭合前不贴空白、闭合后不接数字，
 * 因此 `Price is $100 and $200` 不会被误判为公式。
 */
function pushTextWithInlineSyntax(out: DocNode[], value: string, marks: readonly DocMark[]): void {
  if (!value) {
    return;
  }
  if (marks.some((mark) => mark.type === 'highlight')) {
    out.push(textNode(value, marks));
    return;
  }
  let last = 0;
  HIGHLIGHT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HIGHLIGHT_RE.exec(value)) !== null) {
    pushMathSegments(out, value.slice(last, match.index), marks);
    const highlighted = match[1] ?? '';
    if (highlighted.length > 0) {
      out.push(textNode(highlighted, withMark(marks, { type: 'highlight' })));
    }
    last = match.index + match[0].length;
  }
  pushMathSegments(out, value.slice(last), marks);
}

function pushMathSegments(out: DocNode[], value: string, marks: readonly DocMark[]): void {
  if (!value) {
    return;
  }
  let last = 0;
  STRICT_INLINE_MATH_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = STRICT_INLINE_MATH_RE.exec(value)) !== null) {
    if (match.index > last) {
      out.push(textNode(value.slice(last, match.index), marks));
    }
    const latex = (match[1] ?? '').trim();
    if (latex) {
      out.push({ type: 'inlineMath', attrs: { latex }, ...(marks.length > 0 ? { marks } : {}) });
    } else if (match.index > last || match[0].length > 0) {
      out.push(textNode(value.slice(match.index, match.index + match[0].length), marks));
    }
    last = match.index + match[0].length;
  }
  if (last < value.length) {
    out.push(textNode(value.slice(last), marks));
  }
}

function imageAttrsFrom(
  node: MdNode,
): { src: string; alt: string | null; title: string | null } | null {
  const src = normalizeMediaSrc(strOf(node['url']));
  if (!src) {
    return null;
  }
  return {
    src,
    alt: strOf(node['alt']) || null,
    title: strOf(node['title']) || null,
  };
}

interface SoleMediaChild {
  readonly image: MdNode;
  readonly link: MdNode | undefined;
}

function soleMediaChild(paragraph: MdNode): SoleMediaChild | null {
  const kids = childrenOf(paragraph);
  if (kids.length !== 1) {
    return null;
  }
  const first = kids[0];
  if (!first) {
    return null;
  }
  if (first['type'] === 'image') {
    return { image: first, link: undefined };
  }
  if (first['type'] === 'link') {
    const inner = childrenOf(first);
    if (inner.length === 1 && inner[0]?.['type'] === 'image') {
      return { image: inner[0], link: first };
    }
  }
  return null;
}

function mediaBlockFrom(media: SoleMediaChild): DocNode {
  const attrs = imageAttrsFrom(media.image);
  if (!attrs) {
    return { type: 'paragraph' };
  }
  const linkUrl = media.link ? strOf(media.link['url']) : '';
  const safeHref = media.link && isSafeEditorLinkUrl(linkUrl) ? linkUrl : null;
  return {
    type: 'mediaBlock',
    attrs: safeHref ? { ...attrs, href: safeHref } : attrs,
  };
}

function headingDepth(node: MdNode): number {
  const depth = Number(node['depth'] ?? 1);
  return Number.isInteger(depth) && depth >= 1 && depth <= 6 ? depth : 1;
}

function listToDocNodes(node: MdNode, source: string): DocNode[] {
  const items = childrenOf(node).filter((item) => item['type'] === 'listItem');
  if (items.length === 0) {
    return [];
  }
  const hasTask = items.some((item) => item['checked'] === true || item['checked'] === false);
  const content = items.map((item): DocNode => {
    const blocks = childrenOf(item).flatMap((child) => convertBlock(child, source));
    const normalized =
      blocks[0]?.type === 'paragraph' ? blocks : [{ type: 'paragraph' } as DocNode, ...blocks];
    return hasTask
      ? { type: 'taskItem', attrs: { checked: item['checked'] === true }, content: normalized }
      : { type: 'listItem', content: normalized };
  });
  if (hasTask) {
    return [{ type: 'taskList', content }];
  }
  const ordered = node['ordered'] === true;
  const start = Number(node['start'] ?? 1);
  const attrs = ordered && Number.isInteger(start) && start !== 1 ? { start } : undefined;
  return [{ type: ordered ? 'orderedList' : 'bulletList', ...(attrs ? { attrs } : {}), content }];
}

function tableToDocNodes(node: MdNode, source: string): DocNode[] {
  const rows = childrenOf(node).filter((row) => row['type'] === 'tableRow');
  if (rows.length === 0) {
    return [];
  }
  const tableRows = rows.map((row, rowIndex): DocNode => {
    const cells = childrenOf(row)
      .filter((cell) => cell['type'] === 'tableCell' || cell['type'] === 'tableHeader')
      .map((cell): DocNode => ({
        type: rowIndex === 0 ? 'tableHeader' : 'tableCell',
        content: [{ type: 'paragraph', content: convertInline(childrenOf(cell), [], source) }],
      }));
    return { type: 'tableRow', content: cells };
  });
  return [{ type: 'table', content: tableRows }];
}

function convertBlock(node: MdNode, source: string): readonly DocNode[] {
  switch (node['type']) {
    case 'heading':
      return [
        {
          type: 'heading',
          attrs: { level: headingDepth(node) },
          content: convertInline(childrenOf(node), [], source),
        },
      ];
    case 'paragraph': {
      const media = soleMediaChild(node);
      if (media) {
        return [mediaBlockFrom(media)];
      }
      return [{ type: 'paragraph', content: convertInline(childrenOf(node), [], source) }];
    }
    case 'blockquote':
      return [{ type: 'blockquote', content: blocksOrEmptyParagraph(childrenOf(node), source) }];
    case 'clipopoCallout':
      return [
        {
          type: 'callout',
          attrs: {
            calloutType: strOf(node['calloutType']) || 'note',
            title: strOf(node['title']) || null,
          },
          content: blocksOrEmptyParagraph(childrenOf(node), source),
        },
      ];
    case 'code': {
      const value = strOf(node['value']);
      const lang = strOf(node['lang']).trim();
      return [
        {
          type: 'codeBlock',
          attrs: { language: lang.length > 0 ? lang : null },
          content: value.length > 0 ? [textNode(value, [])] : [],
        },
      ];
    }
    case 'thematicBreak':
      return [{ type: 'horizontalRule' }];
    case 'list':
      return listToDocNodes(node, source);
    case 'table':
      return tableToDocNodes(node, source);
    case 'math': {
      const latex = strOf(node['value']).trim();
      return latex ? [{ type: 'blockMath', attrs: { latex } }] : [];
    }
    case 'yaml':
      return [rawBlock(source, node, `---\n${strOf(node['value'])}\n---`)];
    case 'html':
      return [rawBlock(source, node, strOf(node['value']))];
    case 'footnoteDefinition':
      return [rawBlock(source, node, `[^${strOf(node['identifier'])}]:`)];
    default: {
      const fallback = strOf(node['value']);
      if (fallback.trim()) {
        return [rawBlock(source, node, fallback)];
      }
      return [];
    }
  }
}

function rawBlock(source: string, node: MdNode, fallback: string): DocNode {
  return { type: 'rawMarkdownBlock', attrs: { value: rawSlice(source, node, fallback) } };
}

function blocksOrEmptyParagraph(children: readonly MdNode[], source: string): readonly DocNode[] {
  const blocks = children.flatMap((child) => convertBlock(child, source));
  return blocks.length > 0 ? blocks : [{ type: 'paragraph' }];
}

function popExtraMark(extras: DocMark[], close: 'subscript' | 'superscript'): void {
  for (let i = extras.length - 1; i >= 0; i -= 1) {
    if (extras[i]?.type === close) {
      extras.splice(i, 1);
      return;
    }
  }
}

export function convertInline(
  nodes: readonly MdNode[],
  marks: readonly DocMark[],
  source: string,
): readonly DocNode[] {
  const out: DocNode[] = [];
  const extras: DocMark[] = [];
  for (const node of nodes) {
    const currentMarks = extras.reduce(withMark, marks);
    switch (node['type']) {
      case 'text':
        pushTextWithInlineSyntax(out, strOf(node['value']), currentMarks);
        break;
      case 'emphasis':
        out.push(
          ...convertInline(childrenOf(node), withMark(currentMarks, { type: 'italic' }), source),
        );
        break;
      case 'strong':
        out.push(
          ...convertInline(childrenOf(node), withMark(currentMarks, { type: 'bold' }), source),
        );
        break;
      case 'delete':
        out.push(
          ...convertInline(childrenOf(node), withMark(currentMarks, { type: 'strike' }), source),
        );
        break;
      case 'inlineCode': {
        const codeText = strOf(node['value']);
        if (codeText.length > 0) {
          out.push(textNode(codeText, withMark(currentMarks, { type: 'code' })));
        }
        break;
      }
      case 'link': {
        const url = strOf(node['url']);
        const linkMarks = isSafeEditorLinkUrl(url)
          ? withMark(currentMarks, linkMark(url))
          : currentMarks;
        out.push(...convertInline(childrenOf(node), linkMarks, source));
        break;
      }
      case 'image': {
        const attrs = imageAttrsFrom(node);
        if (attrs) {
          out.push({
            type: 'inlineImage',
            attrs,
            ...(currentMarks.length > 0 ? { marks: currentMarks } : {}),
          });
        }
        break;
      }
      case 'inlineMath': {
        const latex = strOf(node['value']).trim();
        if (latex) {
          out.push({ type: 'inlineMath', attrs: { latex } });
        }
        break;
      }
      case 'break':
        out.push({ type: 'hardBreak' });
        break;
      case 'html': {
        const tag = strOf(node['value']).trim().toLowerCase();
        if (SUB_OPEN_RE.test(tag)) {
          extras.push({ type: 'subscript' });
        } else if (SUP_OPEN_RE.test(tag)) {
          extras.push({ type: 'superscript' });
        } else if (SUB_CLOSE_RE.test(tag)) {
          popExtraMark(extras, 'subscript');
        } else if (SUP_CLOSE_RE.test(tag)) {
          popExtraMark(extras, 'superscript');
        } else if (strOf(node['value'])) {
          out.push(textNode(strOf(node['value']), currentMarks));
        }
        break;
      }
      case 'footnoteReference': {
        const refText = rawSlice(source, node, `[^${strOf(node['identifier'])}]`);
        if (refText.length > 0) {
          out.push(textNode(refText, currentMarks));
        }
        break;
      }
      default: {
        const value = strOf(node['value']);
        if (value) {
          out.push(textNode(value, currentMarks));
        }
        break;
      }
    }
  }
  return out;
}

export function mdastToDocJson(root: MdNode, source: string): DocNode {
  const blocks = childrenOf(root).flatMap((child) => convertBlock(child, source));
  return { type: 'doc', content: blocks.length > 0 ? blocks : [{ type: 'paragraph' }] };
}
