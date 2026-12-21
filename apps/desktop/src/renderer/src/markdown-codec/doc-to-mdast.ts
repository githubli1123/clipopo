import type { DocMark, DocNode, MdNode } from './types.js';

const FOOTNOTE_REF_RE = /^\[\^[^\]\n]+\]$/;

function attrsOf(node: DocNode | DocMark): Readonly<Record<string, unknown>> {
  const attrs = node.attrs;
  return attrs ?? {};
}

function attrStr(node: DocNode, key: string): string {
  const value = attrsOf(node)[key];
  return typeof value === 'string' ? value : '';
}

function contentOf(node: DocNode): readonly DocNode[] {
  const content = node.content;
  return Array.isArray(content) ? (content as readonly DocNode[]) : [];
}

function textOfBlocks(node: DocNode): string {
  return contentOf(node)
    .map((child) => (child.type === 'text' ? (child.text ?? '') : ''))
    .join('');
}

function imageToMdast(node: DocNode): MdNode {
  const title = attrStr(node, 'title');
  return {
    type: 'image',
    url: attrStr(node, 'src'),
    alt: attrStr(node, 'alt'),
    ...(title ? { title } : {}),
  };
}

function linkHrefOf(marks: readonly DocMark[] | undefined): string | null {
  const link = marks?.find((mark) => mark.type === 'link');
  if (!link) {
    return null;
  }
  const href = attrsOf(link)['href'];
  return typeof href === 'string' ? href : null;
}

function mediaBlockToParagraph(node: DocNode): MdNode {
  const image = imageToMdast(node);
  const href = attrStr(node, 'href') || linkHrefOf(node.marks);
  return {
    type: 'paragraph',
    children: [href ? { type: 'link', url: href, children: [image] } : image],
  };
}

function textToMdast(node: DocNode): MdNode {
  const text = node.text ?? '';
  const marks = node.marks ?? [];
  const types = new Set(marks.map((mark) => mark.type));
  if (types.size === 0 && FOOTNOTE_REF_RE.test(text)) {
    return { type: 'clipopoFootnoteRef', value: text };
  }
  let current: MdNode = { type: 'text', value: text };
  if (types.has('code')) {
    current = { type: 'inlineCode', value: text };
  }
  if (types.has('strike')) {
    current = { type: 'delete', children: [current] };
  }
  if (types.has('italic')) {
    current = { type: 'emphasis', children: [current] };
  }
  if (types.has('bold')) {
    current = { type: 'strong', children: [current] };
  }
  if (types.has('subscript')) {
    current = { type: 'clipopoSub', children: [current] };
  }
  if (types.has('superscript')) {
    current = { type: 'clipopoSup', children: [current] };
  }
  if (types.has('highlight')) {
    current = { type: 'clipopoHighlight', children: [current] };
  }
  const href = linkHrefOf(marks);
  if (href !== null) {
    current = { type: 'link', url: href, children: [current] };
  }
  return current;
}

export function convertInline(nodes: readonly DocNode[]): readonly MdNode[] {
  const out: MdNode[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        out.push(textToMdast(node));
        break;
      case 'inlineImage': {
        const image = imageToMdast(node);
        const href = linkHrefOf(node.marks);
        out.push(href !== null ? { type: 'link', url: href, children: [image] } : image);
        break;
      }
      case 'inlineMath':
        out.push({ type: 'inlineMath', value: attrStr(node, 'latex') });
        break;
      case 'hardBreak':
        out.push({ type: 'break' });
        break;
      default:
        break;
    }
  }
  return out;
}

function cellInline(node: DocNode): readonly MdNode[] {
  const inline: MdNode[] = [];
  for (const block of contentOf(node)) {
    if (block.type === 'paragraph') {
      inline.push(...convertInline(contentOf(block)));
    }
  }
  return inline;
}

function tableToMdast(node: DocNode): MdNode {
  const rows = contentOf(node)
    .filter((row) => row.type === 'tableRow')
    .map((row): MdNode => ({
      type: 'tableRow',
      children: contentOf(row).map((cell): MdNode => ({
        type: 'tableCell',
        children: cellInline(cell),
      })),
    }));
  return { type: 'table', children: rows };
}

function listItemToMdast(node: DocNode, task: boolean): MdNode {
  const children = convertBlocks(contentOf(node));
  if (!task) {
    return { type: 'listItem', spread: false, children };
  }
  return { type: 'listItem', spread: false, checked: attrsOf(node)['checked'] === true, children };
}

function listToMdast(node: DocNode, ordered: boolean, task: boolean): MdNode {
  const children = contentOf(node).map((item) => listItemToMdast(item, task));
  const start = Number(attrsOf(node)['start'] ?? 1);
  return {
    type: 'list',
    ordered,
    spread: false,
    ...(ordered && Number.isInteger(start) && start > 1 ? { start } : {}),
    children,
  };
}

export function convertBlocks(nodes: readonly DocNode[]): readonly MdNode[] {
  const out: MdNode[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case 'heading':
        out.push({
          type: 'heading',
          depth: Number(attrsOf(node)['level'] ?? 1),
          children: convertInline(contentOf(node)),
        });
        break;
      case 'paragraph':
        out.push({ type: 'paragraph', children: convertInline(contentOf(node)) });
        break;
      case 'mediaBlock':
        out.push(mediaBlockToParagraph(node));
        break;
      case 'blockquote':
        out.push({ type: 'blockquote', children: convertBlocks(contentOf(node)) });
        break;
      case 'callout':
        out.push({
          type: 'clipopoCallout',
          calloutType: attrStr(node, 'calloutType') || 'note',
          title: attrStr(node, 'title') || null,
          children: convertBlocks(contentOf(node)),
        });
        break;
      case 'codeBlock': {
        const lang = attrStr(node, 'language').trim();
        out.push({
          type: 'code',
          ...(lang ? { lang } : {}),
          value: textOfBlocks(node),
        });
        break;
      }
      case 'bulletList':
        out.push(listToMdast(node, false, false));
        break;
      case 'orderedList':
        out.push(listToMdast(node, true, false));
        break;
      case 'taskList':
        out.push(listToMdast(node, false, true));
        break;
      case 'table':
        out.push(tableToMdast(node));
        break;
      case 'horizontalRule':
        out.push({ type: 'thematicBreak' });
        break;
      case 'blockMath':
        out.push({ type: 'math', value: attrStr(node, 'latex') });
        break;
      case 'rawMarkdownBlock':
        out.push({ type: 'clipopoRawBlock', value: attrStr(node, 'value') });
        break;
      case 'inlineImage':
        out.push({ type: 'paragraph', children: [imageToMdast(node)] });
        break;
      default:
        break;
    }
  }
  return out;
}

export function docJsonToMdast(doc: DocNode): MdNode {
  return { type: 'root', children: convertBlocks(contentOf(doc)) };
}
